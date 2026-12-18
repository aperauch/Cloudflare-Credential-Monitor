// Usage numbers for the API (decision 37), read from the tables that worker/scan/usage.ts fills.
import type { SourcesResponse, UnknownToken, UsageDetail, UsageSummary } from "../shared/api.ts";
import { HOUR_MS } from "../shared/credentials.ts";
import { classifyIp, clientFromUserAgent } from "../shared/network.ts";
import { DAY, batchResults, nowIso } from "./lib.ts";

const BUCKET_MS = 4 * HOUR_MS;
const BUCKETS = 42;

export interface UsageContext {
  start: number;
  end: number;
  /** Accounts whose audit logs have been read. */
  accounts: Set<string>;
}

/** The 7-day window ends at the newest synced hour, so the numbers match what has actually been read. */
export async function usageContext(db: D1Database): Promise<UsageContext | null> {
  const rows = (await db.prepare("SELECT account_id, synced_through FROM usage_sync WHERE synced_through IS NOT NULL").all<{ account_id: string; synced_through: string }>()).results;
  if (rows.length === 0) return null;
  const end = Math.max(...rows.map((r) => Date.parse(r.synced_through)));
  return { start: end - 7 * DAY, end, accounts: new Set(rows.map((r) => r.account_id)) };
}

/** Whether usage applies to this credential: API tokens on an account (or, for user tokens, any account) we read. */
export function usageCovers(ctx: UsageContext | null, type: string, scopeId: string): boolean {
  if (!ctx) return false;
  if (type === "account_token") return ctx.accounts.has(scopeId);
  return type === "user_token" && ctx.accounts.size > 0;
}

export async function usageSummaries(db: D1Database, ctx: UsageContext): Promise<Map<string, UsageSummary>> {
  const startIso = nowIso(ctx.start);
  const endIso = nowIso(ctx.end);
  const [totals, buckets, last] = await batchResults(db, [
    db
      .prepare("SELECT token_id, SUM(requests) AS requests, COUNT(DISTINCT ip) AS ips FROM token_usage_hourly WHERE hour >= ? AND hour < ? GROUP BY token_id")
      .bind(startIso, endIso),
    db
      .prepare("SELECT token_id, hour, SUM(requests) AS requests FROM token_usage_hourly WHERE hour >= ? AND hour < ? GROUP BY token_id, hour")
      .bind(startIso, endIso),
    db.prepare(
      `SELECT token_id, at, ip, user_agent, ray_id FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY token_id ORDER BY at DESC) AS rn FROM token_usage_events) WHERE rn = 1`,
    ),
  ]);
  const map = new Map<string, UsageSummary>();
  const get = (token: string) => {
    let summary = map.get(token);
    if (!summary) {
      summary = { requests: 0, series: new Array(BUCKETS).fill(0), ipCount: 0, last: null };
      map.set(token, summary);
    }
    return summary;
  };
  for (const r of totals.results as { token_id: string; requests: number; ips: number }[]) {
    const s = get(r.token_id);
    s.requests = r.requests;
    s.ipCount = r.ips;
  }
  for (const r of buckets.results as { token_id: string; hour: string; requests: number }[]) {
    const bucket = Math.floor((Date.parse(r.hour) - ctx.start) / BUCKET_MS);
    const series = get(r.token_id).series;
    if (bucket >= 0 && bucket < BUCKETS) series[bucket] = (series[bucket] ?? 0) + r.requests;
  }
  for (const r of last.results as { token_id: string; at: string; ip: string | null; user_agent: string | null; ray_id: string | null }[]) {
    get(r.token_id).last = { at: r.at, ip: r.ip, network: classifyIp(r.ip), client: clientFromUserAgent(r.user_agent), rayId: r.ray_id };
  }
  return map;
}

export const emptySummary = (): UsageSummary => ({ requests: 0, series: new Array(BUCKETS).fill(0), ipCount: 0, last: null });

const UNKNOWN_SHOWN = 200;

interface TokenActorDbRow {
  token_id: string;
  account_id: string;
  actor_type: string | null;
  actor_email: string | null;
  token_name: string | null;
  last_seen_at: string;
}

/**
 * Decision 57: API tokens used in the usage window that no scan found. A token is known when any credential row has
 * its ID (removed ones too: a deleted token isn't "unmonitored") or when it's a source's own scanning token.
 */
export async function unknownTokens(
  db: D1Database,
  options: { scannerTokens: Set<string>; coveredEmails: Set<string>; accountNames: Map<string, string> },
): Promise<SourcesResponse["unknownTokens"]> {
  const ctx = await usageContext(db);
  if (!ctx) return { available: false, window: null, items: [], truncated: false };
  const startIso = nowIso(ctx.start);
  const endIso = nowIso(ctx.end);
  const [actorRows, totals, last] = await batchResults(db, [
    db
      .prepare(
        `SELECT a.* FROM token_actors a WHERE a.last_seen_at >= ?
         AND NOT EXISTS (SELECT 1 FROM credentials c WHERE c.cloudflare_id = a.token_id AND c.type IN ('account_token', 'user_token'))`,
      )
      .bind(startIso),
    db.prepare("SELECT token_id, SUM(requests) AS requests FROM token_usage_hourly WHERE hour >= ? AND hour < ? GROUP BY token_id").bind(startIso, endIso),
    db.prepare(
      `SELECT token_id, ip, user_agent FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY token_id ORDER BY at DESC) AS rn FROM token_usage_events) WHERE rn = 1`,
    ),
  ]);
  const requests = new Map((totals.results as { token_id: string; requests: number }[]).map((r) => [r.token_id, Number(r.requests)]));
  const lastEvent = new Map((last.results as { token_id: string; ip: string | null; user_agent: string | null }[]).map((r) => [r.token_id, r]));

  const byToken = new Map<string, UnknownToken>();
  for (const r of actorRows.results as TokenActorDbRow[]) {
    if (options.scannerTokens.has(r.token_id)) continue;
    const kind: UnknownToken["kind"] = r.actor_type === "user" ? "user" : r.actor_type === "account" ? "account" : "other";
    const item = byToken.get(r.token_id) ?? {
      tokenId: r.token_id,
      name: null,
      kind,
      ownerEmail: null,
      ownerCovered: false,
      accounts: [],
      requests: requests.get(r.token_id) ?? 0,
      lastUsedAt: r.last_seen_at,
      last: null,
    };
    item.name ??= r.token_name;
    item.ownerEmail ??= r.actor_email;
    item.accounts.push({ id: r.account_id, name: options.accountNames.get(r.account_id) ?? null });
    if (r.last_seen_at > item.lastUsedAt) item.lastUsedAt = r.last_seen_at;
    byToken.set(r.token_id, item);
  }
  const items = [...byToken.values()]
    .map((item) => {
      const event = lastEvent.get(item.tokenId);
      return {
        ...item,
        ownerCovered: item.kind === "user" && item.ownerEmail !== null && options.coveredEmails.has(item.ownerEmail),
        last: event ? { ip: event.ip, network: classifyIp(event.ip), client: clientFromUserAgent(event.user_agent) } : null,
      };
    })
    .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  return {
    available: true,
    window: { start: startIso, end: endIso },
    items: items.slice(0, UNKNOWN_SHOWN),
    truncated: items.length > UNKNOWN_SHOWN,
  };
}

export async function usageDetail(db: D1Database, ctx: UsageContext | null, tokenId: string, covered: boolean, reason: string): Promise<UsageDetail> {
  if (!ctx || !covered) {
    return { available: false, reason, window: null, requests: 0, errors: 0, hourly: [], ips: [], clients: [], recent: [] };
  }
  const startIso = nowIso(ctx.start);
  const endIso = nowIso(ctx.end);
  const [rows, recent] = await batchResults(db, [
    db
      .prepare("SELECT hour, ip, client, requests, errors, last_at FROM token_usage_hourly WHERE token_id = ? AND hour >= ? AND hour < ?")
      .bind(tokenId, startIso, endIso),
    db.prepare("SELECT * FROM token_usage_events WHERE token_id = ? ORDER BY at DESC LIMIT 25").bind(tokenId),
  ]);
  const hours = new Map<string, { requests: number; errors: number }>();
  const ips = new Map<string, { requests: number; errors: number; lastAt: string; client: string | null }>();
  const clients = new Map<string, number>();
  let requests = 0;
  let errors = 0;
  for (const r of rows.results as { hour: string; ip: string; client: string; requests: number; errors: number; last_at: string }[]) {
    requests += r.requests;
    errors += r.errors;
    const h = hours.get(r.hour) ?? { requests: 0, errors: 0 };
    h.requests += r.requests;
    h.errors += r.errors;
    hours.set(r.hour, h);
    const ip = ips.get(r.ip) ?? { requests: 0, errors: 0, lastAt: r.last_at, client: r.client || null };
    ip.requests += r.requests;
    ip.errors += r.errors;
    if (r.last_at >= ip.lastAt) {
      ip.lastAt = r.last_at;
      ip.client = r.client || null;
    }
    ips.set(r.ip, ip);
    clients.set(r.client, (clients.get(r.client) ?? 0) + r.requests);
  }
  const hourly = Array.from({ length: 168 }, (_, i) => {
    const hour = nowIso(ctx.start + i * HOUR_MS);
    return { hour, ...(hours.get(hour) ?? { requests: 0, errors: 0 }) };
  });
  return {
    available: true,
    reason: null,
    window: { start: startIso, end: endIso },
    requests,
    errors,
    hourly,
    ips: [...ips.entries()]
      .map(([ip, v]) => ({ ip, network: classifyIp(ip), ...v }))
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      .slice(0, 50),
    clients: [...clients.entries()].map(([client, n]) => ({ client: client || null, requests: n })).sort((a, b) => b.requests - a.requests),
    recent: (recent.results as { at: string; ip: string | null; method: string | null; path: string | null; status: number | null; ray_id: string | null; user_agent: string | null; action: string | null }[]).map((e) => ({
      at: e.at,
      ip: e.ip,
      network: classifyIp(e.ip),
      method: e.method,
      path: e.path,
      status: e.status,
      rayId: e.ray_id,
      client: clientFromUserAgent(e.user_agent),
      action: e.action,
    })),
  };
}
