// The OAuth page (decision 63): OAuth sign-ins to the Cloudflare API from the tables worker/scan/usage.ts fills, and the
// managed OAuth settings of Access applications that full scans store (decision 61).
import type { ManagedOAuthApp, ManagedOAuthSummary, OAuthPerson, OAuthSignIns } from "../shared/api.ts";
import { accessAppUrl } from "../shared/labels.ts";
import { classifyIp, clientFromUserAgent } from "../shared/network.ts";
import { oauthFindings } from "../shared/oauth.ts";
import { batchResults, nowIso, type SourceConfig } from "./lib.ts";
import type { SourceState } from "./state.ts";
import { usageContext } from "./usage-views.ts";

const PEOPLE_SHOWN = 200;
const PER_PERSON = 10;

/** Each account source's account ID and name, from its latest scan when there is one. */
export function accountNames(configured: SourceConfig[], states: Map<string, SourceState>): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of configured) {
    if (s.kind !== "account" || !s.accountId) continue;
    const state = states.get(s.id);
    names.set(s.accountId, state?.parsed.coverage?.[0]?.accountName ?? s.label ?? state?.parsed.label ?? s.accountId);
  }
  return names;
}

/**
 * Decision 61: managed OAuth settings from every account source, deduplicated by account and app. Findings are worked
 * out here rather than at scan time, so a change to the recommendations applies without a new scan.
 */
export function managedOAuth(configured: SourceConfig[], states: Map<string, SourceState>): ManagedOAuthSummary {
  const names = accountNames(configured, states);
  const apps = new Map<string, ManagedOAuthApp>();
  const unreadable: string[] = [];
  let checked = false;
  let available = false;
  for (const s of configured) {
    const stored = states.get(s.id)?.parsed.oauthApps;
    if (s.kind !== "account" || !s.accountId || stored === undefined) continue;
    checked = true;
    const accountName = names.get(s.accountId) ?? s.accountId;
    if (stored === null) {
      unreadable.push(accountName);
      continue;
    }
    available = true;
    for (const app of stored) {
      apps.set(`${s.accountId}:${app.appId}`, {
        ...app,
        account: { id: s.accountId, name: accountName },
        findings: oauthFindings(app),
        cloudflareUrl: accessAppUrl(s.accountId, app.appId),
      });
    }
  }
  return {
    checked,
    available,
    apps: [...apps.values()].sort((a, b) => Number(b.findings.length > 0) - Number(a.findings.length > 0) || a.name.localeCompare(b.name)),
    unreadableAccounts: [...new Set(unreadable)].sort(),
  };
}

interface ActivityDbRow {
  account_id: string;
  user_id: string;
  ip: string;
  client: string;
  requests: number;
  changes: number;
  errors: number;
  last_at: string;
}

interface ChangeDbRow {
  account_id: string;
  user_id: string;
  at: string;
  ip: string | null;
  method: string | null;
  path: string | null;
  status: number | null;
  user_agent: string | null;
  action: string | null;
}

/** Decision 63: who used OAuth in the usage window, merged across accounts by Cloudflare user. */
export async function oauthSignIns(db: D1Database, names: Map<string, string>): Promise<OAuthSignIns> {
  const syncRows = (
    await db
      .prepare("SELECT account_id, ok, error, http_status FROM usage_sync")
      .all<{ account_id: string; ok: number; error: string | null; http_status: number | null }>()
  ).results;
  const synced = new Map(syncRows.map((r) => [r.account_id, r]));
  const accounts: OAuthSignIns["accounts"] = [...names].map(([id, name]) => {
    const row = synced.get(id);
    const state = !row ? "not_read" : row.ok ? "read" : row.http_status === 403 ? "no_permission" : "failing";
    return { id, name, state, error: row && !row.ok ? row.error : null };
  });
  const checked = accounts.some((a) => a.state !== "not_read");
  const ctx = await usageContext(db);
  if (!ctx) return { checked, available: false, window: null, accounts, people: [], truncated: false };

  const startIso = nowIso(ctx.start);
  const endIso = nowIso(ctx.end);
  const [activity, users, changes] = await batchResults(db, [
    db
      .prepare(
        `SELECT account_id, user_id, ip, client, SUM(requests) AS requests, SUM(changes) AS changes, SUM(errors) AS errors, MAX(last_at) AS last_at
         FROM oauth_activity_hourly WHERE hour >= ? AND hour < ? GROUP BY account_id, user_id, ip, client`,
      )
      .bind(startIso, endIso),
    db.prepare("SELECT user_id, email, last_seen_at FROM oauth_users ORDER BY last_seen_at DESC"),
    db
      .prepare(
        `SELECT account_id, user_id, at, ip, method, path, status, user_agent, action FROM (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY at DESC) AS rn FROM oauth_events WHERE at >= ?) WHERE rn <= ${PER_PERSON}
         ORDER BY at DESC`,
      )
      .bind(startIso),
  ]);

  // The newest email any account recorded for each person.
  const emails = new Map<string, string>();
  for (const u of users.results as { user_id: string; email: string | null }[]) if (u.email && !emails.has(u.user_id)) emails.set(u.user_id, u.email);

  type Building = OAuthPerson & { ipMap: Map<string, OAuthPerson["ips"][number]>; clientMap: Map<string, OAuthPerson["clients"][number]> };
  const people = new Map<string, Building>();
  for (const r of activity.results as ActivityDbRow[]) {
    const p: Building = people.get(r.user_id) ?? {
      userId: r.user_id,
      email: emails.get(r.user_id) ?? null,
      requests: 0,
      changes: 0,
      errors: 0,
      lastSeenAt: r.last_at,
      clients: [],
      accounts: [],
      ips: [],
      recentChanges: [],
      ipMap: new Map(),
      clientMap: new Map(),
    };
    // D1 returns SUM() as a JavaScript number; add in JavaScript, not SQL.
    p.requests += Number(r.requests);
    p.changes += Number(r.changes);
    p.errors += Number(r.errors);
    if (r.last_at > p.lastSeenAt) p.lastSeenAt = r.last_at;
    if (!p.accounts.some((a) => a.id === r.account_id)) p.accounts.push({ id: r.account_id, name: names.get(r.account_id) ?? null });
    const ip = p.ipMap.get(r.ip) ?? { ip: r.ip, network: classifyIp(r.ip), requests: 0, lastSeenAt: r.last_at };
    ip.requests += Number(r.requests);
    if (r.last_at > ip.lastSeenAt) ip.lastSeenAt = r.last_at;
    p.ipMap.set(r.ip, ip);
    // Mapped again on read, so a label stored before a client was named (raw user agent) shows the name now.
    const label = r.client ? (clientFromUserAgent(r.client) ?? r.client) : "";
    const client = p.clientMap.get(label) ?? { client: label || null, requests: 0, lastSeenAt: r.last_at };
    client.requests += Number(r.requests);
    if (r.last_at > client.lastSeenAt) client.lastSeenAt = r.last_at;
    p.clientMap.set(label, client);
    people.set(r.user_id, p);
  }
  for (const c of changes.results as ChangeDbRow[]) {
    people.get(c.user_id)?.recentChanges.push({
      at: c.at,
      accountId: c.account_id,
      action: c.action,
      method: c.method,
      path: c.path,
      status: c.status,
      client: clientFromUserAgent(c.user_agent),
      ip: c.ip,
    });
  }

  const list = [...people.values()]
    .map(({ ipMap, clientMap, ...p }) => ({
      ...p,
      ips: [...ipMap.values()].filter((i) => i.ip).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)).slice(0, PER_PERSON),
      clients: [...clientMap.values()].sort((a, b) => b.requests - a.requests),
    }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  return { checked, available: true, window: { start: startIso, end: endIso }, accounts, people: list.slice(0, PEOPLE_SHOWN), truncated: list.length > PEOPLE_SHOWN };
}
