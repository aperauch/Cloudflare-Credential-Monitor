// GET /api/overview (decision 42): the state of every credential now, and what the monitor did in a time range.
import type { AlertKind, OverviewResponse } from "../shared/api.ts";
import { DAY_MS, HOUR_MS, NEEDS_ACTION, type CredentialType } from "../shared/credentials.ts";
import { bucketMs, buckets } from "../shared/overview.ts";
import { adminEmails, batchResults, HttpError, loadSettings, nowIso } from "./lib.ts";
import { managedOAuth } from "./oauth.ts";
import { allSources } from "./sources.ts";
import { sourceStates } from "./state.ts";
import { CREDENTIAL_SELECT, toCredentialRow, type CredentialDbRow } from "./views.ts";

const MINUTE_MS = 60_000;
/** Alert history is kept 365 days. */
const MAX_RANGE_MS = 366 * DAY_MS;

export async function overview(
  db: D1Database,
  env: Env,
  query: { from?: string | undefined; to?: string | undefined; offset?: string | undefined },
): Promise<OverviewResponse> {
  const now = Date.now();
  const to = Math.min(query.to ? Date.parse(query.to) : now, now);
  const from = query.from ? Date.parse(query.from) : to - 7 * DAY_MS;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw new HttpError(400, "bad_range", "Choose a start time before the end time.");
  if (to - from > MAX_RANGE_MS) throw new HttpError(400, "bad_range", "Choose a range of 365 days or less.");
  const offsetMinutes = Number(query.offset ?? 0);
  const offsetMs = Number.isFinite(offsetMinutes) && Math.abs(offsetMinutes) <= 14 * 60 ? offsetMinutes * MINUTE_MS : 0;
  const fromIso = nowIso(from);
  const toIso = nowIso(to);
  const activityBuckets = buckets(from, to, bucketMs(to - from), offsetMs);
  // Usage is stored per hour, so its chart never uses buckets smaller than an hour.
  const usageBuckets = buckets(from, to, Math.max(bucketMs(to - from), HOUR_MS), offsetMs);

  // ---- credentials now
  const settings = await loadSettings(db);
  const rows = (await db.prepare(`${CREDENTIAL_SELECT} WHERE c.removed_at IS NULL`).all<CredentialDbRow>()).results;
  const creds = rows.map((r) => toCredentialRow(r, settings.thresholds, now, new Set()));
  const soon = now + 30 * DAY_MS;
  const expiringSoon = (c: (typeof creds)[number]) =>
    !c.muted && c.status !== "disabled" && c.expiresAt !== null && Date.parse(c.expiresAt) > now && Date.parse(c.expiresAt) <= soon;
  const byType = new Map<CredentialType, OverviewResponse["credentials"]["byType"][number]>();
  for (const c of creds) {
    const t = byType.get(c.type) ?? { type: c.type, total: 0, needsAction: 0, expiringNext30: 0, noExpiry: 0 };
    t.total++;
    if (!c.muted && NEEDS_ACTION.has(c.status)) t.needsAction++;
    if (expiringSoon(c)) t.expiringNext30++;
    if (!c.muted && c.status === "no_expiry") t.noExpiry++;
    byType.set(c.type, t);
  }
  const count = (status: string) => creds.filter((c) => !c.muted && c.status === status).length;

  // Usage hours start on the hour; include the hour the range starts in.
  const usageFrom = nowIso(Math.floor(from / HOUR_MS) * HOUR_MS);
  const [firstSeen, removed, expiredInRange, alertRows, deliveryRows, scanRows, usageRows, usageTop, usageTokens, usageMeta, adminRows, userRows, channelRows, stateRows, oauthRows, oauthMeta] =
    await batchResults(db, [
      db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE first_seen_at >= ? AND first_seen_at < ?").bind(fromIso, toIso),
      db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE removed_at >= ? AND removed_at < ?").bind(fromIso, toIso),
      db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE expires_at >= ? AND expires_at < ?").bind(fromIso, toIso),
      db.prepare("SELECT created_at, kind FROM alerts WHERE skip_reason IS NULL AND created_at >= ? AND created_at < ?").bind(fromIso, toIso),
      db
        .prepare("SELECT channel_id, attempted_at, status FROM alert_deliveries WHERE status IN ('sent', 'failed') AND attempted_at >= ? AND attempted_at < ?")
        .bind(fromIso, toIso),
      db.prepare("SELECT status, COUNT(*) AS n FROM scan_runs WHERE started_at >= ? AND started_at < ? GROUP BY status").bind(fromIso, toIso),
      db
        .prepare("SELECT hour, SUM(requests) AS requests, SUM(errors) AS errors FROM token_usage_hourly WHERE hour >= ? AND hour < ? GROUP BY hour")
        .bind(usageFrom, toIso),
      db
        .prepare(
          `SELECT token_id, SUM(requests) AS requests FROM token_usage_hourly WHERE hour >= ? AND hour < ?
           GROUP BY token_id ORDER BY requests DESC LIMIT 5`,
        )
        .bind(usageFrom, toIso),
      db.prepare("SELECT COUNT(DISTINCT token_id) AS n FROM token_usage_hourly WHERE hour >= ? AND hour < ?").bind(usageFrom, toIso),
      db.prepare("SELECT MIN(hour) AS since, COUNT(*) AS n FROM token_usage_hourly"),
      db.prepare("SELECT email FROM admins"),
      db.prepare("SELECT email, last_seen_at FROM users"),
      db.prepare("SELECT enabled FROM channels WHERE deleted_at IS NULL"),
      db.prepare("SELECT source_id, status FROM source_state"),
      // Decision 63: OAuth sign-ins per person in the range; usage_sync says whether any audit logs were read.
      db
        .prepare("SELECT user_id, SUM(requests) AS requests, SUM(changes) AS changes FROM oauth_activity_hourly WHERE hour >= ? AND hour < ? GROUP BY user_id")
        .bind(usageFrom, toIso),
      db.prepare(
        "SELECT MIN(hour) AS since, (SELECT COUNT(*) FROM usage_sync WHERE synced_through IS NOT NULL) AS n, (SELECT COUNT(*) FROM usage_sync) AS tried FROM oauth_activity_hourly",
      ),
    ]);
  const n = (r: D1Result) => ((r.results[0] as { n?: number } | undefined)?.n ?? 0) as number;

  // ---- alerts and messages
  const series = activityBuckets.empty((at) => ({ at, alerts: 0, sent: 0, failed: 0 }));
  const alertsByKind: Partial<Record<AlertKind, number>> = {};
  for (const a of alertRows.results as { created_at: string; kind: AlertKind }[]) {
    const slot = series[activityBuckets.index(a.created_at)];
    if (slot) slot.alerts++;
    alertsByKind[a.kind] = (alertsByKind[a.kind] ?? 0) + 1;
  }
  // One digest updates all its alerts' deliveries with the same channel and time, so that pair is one message.
  const messages = new Map<string, { at: string; ok: boolean }>();
  let alertDeliveriesSent = 0;
  for (const d of deliveryRows.results as { channel_id: string; attempted_at: string; status: string }[]) {
    if (d.status === "sent") alertDeliveriesSent++;
    messages.set(`${d.channel_id} ${d.attempted_at}`, { at: d.attempted_at, ok: d.status === "sent" });
  }
  let messagesSent = 0;
  let messagesFailed = 0;
  for (const m of messages.values()) {
    const slot = series[activityBuckets.index(m.at)];
    if (m.ok) {
      messagesSent++;
      if (slot) slot.sent++;
    } else {
      messagesFailed++;
      if (slot) slot.failed++;
    }
  }
  const scans = { total: 0, succeeded: 0, partial: 0, failed: 0 };
  for (const r of scanRows.results as { status: string; n: number }[]) {
    scans.total += r.n;
    if (r.status === "succeeded" || r.status === "partial" || r.status === "failed") scans[r.status] += r.n;
  }

  // ---- token usage (kept 8 days)
  const usageSeries = usageBuckets.empty((at) => ({ at, requests: 0, errors: 0 }));
  let requests = 0;
  let errors = 0;
  for (const u of usageRows.results as { hour: string; requests: number; errors: number }[]) {
    requests += u.requests;
    errors += u.errors;
    const bucket = usageSeries[usageBuckets.index(u.hour)];
    if (!bucket) continue;
    bucket.requests += u.requests;
    bucket.errors += u.errors;
  }
  const byCloudflareId = new Map(rows.map((r) => [r.cloudflare_id, r]));
  const topTokens = (usageTop.results as { token_id: string; requests: number }[]).flatMap((t) => {
    const row = byCloudflareId.get(t.token_id);
    return row && (row.type === "account_token" || row.type === "user_token")
      ? [{ id: row.id, name: row.name ?? "Unnamed token", type: row.type, requests: t.requests }]
      : [];
  });
  const meta = usageMeta.results[0] as { since: string | null; n: number } | undefined;

  // ---- people, sources, channels
  const admins = new Set([...adminEmails(env), ...(adminRows.results as { email: string }[]).map((a) => a.email)]);
  const users = userRows.results as { email: string; last_seen_at: string }[];
  const endsNow = now - to < 5 * MINUTE_MS;
  const configured = await allSources(env);
  const states = new Map((stateRows.results as { source_id: string; status: string }[]).map((s) => [s.source_id, s.status]));
  const sourcesOk = configured.filter((s) => states.get(s.id) === "ok").length;
  const channels = channelRows.results as { enabled: number }[];
  const oauthPeople = oauthRows.results as { user_id: string; requests: number; changes: number }[];
  const oauthSince = oauthMeta.results[0] as { since: string | null; n: number; tried: number } | undefined;
  const flaggedApps = managedOAuth(configured, await sourceStates(db)).apps.filter((a) => a.findings.length > 0).length;

  return {
    range: { from: fromIso, to: toIso },
    generatedAt: nowIso(now),
    credentials: {
      total: creds.length,
      needsAction: creds.filter((c) => !c.muted && NEEDS_ACTION.has(c.status)).length,
      attention: count("attention"),
      expired: count("expired"),
      expiring: count("expiring"),
      expiringNext30: creds.filter(expiringSoon).length,
      noExpiry: count("no_expiry"),
      muted: creds.filter((c) => c.muted).length,
      disabled: count("disabled"),
      byType: [...byType.values()].sort((a, b) => b.total - a.total),
      nextToExpire: creds
        .filter(
          (c): c is (typeof creds)[number] & { expiresAt: string } =>
            !c.muted && c.status !== "disabled" && c.expiresAt !== null && Date.parse(c.expiresAt) > now,
        )
        .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))
        .slice(0, 10)
        .map((c) => ({ id: c.id, name: c.name ?? "Unnamed token", type: c.type, scopeLabel: c.scope.label, expiresAt: c.expiresAt, status: c.status })),
      firstSeen: n(firstSeen),
      removed: n(removed),
      expiredInRange: n(expiredInRange),
    },
    activity: {
      bucketMinutes: activityBuckets.ms / MINUTE_MS,
      alertsCreated: alertRows.results.length,
      alertsByKind,
      messagesSent,
      messagesFailed,
      alertDeliveriesSent,
      scans,
      series,
    },
    usage: {
      available: (meta?.n ?? 0) > 0,
      since: meta?.since ?? null,
      bucketMinutes: usageBuckets.ms / MINUTE_MS,
      requests,
      errors,
      tokensUsed: n(usageTokens),
      topTokens,
      series: usageSeries,
    },
    oauth: {
      checked: (oauthSince?.tried ?? 0) > 0,
      available: (oauthSince?.n ?? 0) > 0,
      since: oauthSince?.since ?? meta?.since ?? null,
      people: oauthPeople.length,
      requests: oauthPeople.reduce((sum, p) => sum + Number(p.requests), 0),
      changes: oauthPeople.reduce((sum, p) => sum + Number(p.changes), 0),
      flaggedApps,
    },
    people: {
      admins: admins.size,
      viewers: users.filter((u) => !admins.has(u.email)).length,
      visitedInRange: endsNow ? users.filter((u) => u.last_seen_at >= fromIso).length : null,
    },
    sources: { total: configured.length, ok: sourcesOk, failing: configured.length - sourcesOk },
    channels: { total: channels.length, enabled: channels.filter((c) => c.enabled).length },
  };
}
