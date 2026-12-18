// API token usage from Audit Logs v2 (decision 37), and OAuth sign-ins (decision 63). Each scan reads the events made
// with API tokens or OAuth tokens since the last sync, in whole hours and oldest first, and replaces those hours in D1,
// so a retried sync never counts twice. Needs Account Settings Read on the account source (it covers Audit Logs v2);
// without it, both are unavailable.
import { clientFromUserAgent } from "../../shared/network.ts";
import { HOUR_MS } from "../../shared/credentials.ts";
import { DAY, isRecord, nowIso } from "../lib.ts";
import { CloudflareApiError, type CloudflareClient } from "./cloudflare.ts";

const PAGE_SIZE = 1000;
const PAGE_BUDGET = 25;
/** Audit events can arrive a few minutes late, so the newest hours are left for the next sync. */
const LAG_MS = 10 * 60 * 1000;
export const USAGE_KEEP_MS = 8 * DAY;
const RECENT_PER_TOKEN = 25;
const ROWS_PER_INSERT = 12; // 8 columns each, under D1's 100 bound parameters per query
const OAUTH_ROWS_PER_INSERT = 11; // 9 columns each
const CHANGE_TYPES = new Set(["create", "update", "delete"]);

type Text = string | undefined;

interface AuditEvent {
  id: string;
  /** `type` is view, create, update, or delete. */
  action: { time: Text; result: Text; description: Text; type: Text };
  /**
   * `type` is "user" for user tokens (with the owner's `email`) and "account" for account tokens. `context` is
   * "api_token" or "oauth"; OAuth events carry the user's `id`, and usually their `email`.
   */
  actor: { id: Text; context: Text; ip_address: Text; type: Text; email: Text; token: { id: Text; name: Text } };
  raw: { cf_ray_id: Text; method: Text; status_code: number | undefined; uri: Text; user_agent: Text };
}

const text = (v: unknown): Text => (typeof v === "string" && v ? v : undefined);
const part = (v: unknown) => (isRecord(v) ? v : {});

/**
 * An Audit Logs v2 event with only the fields the sync reads, each checked
 * (external data is parsed at the boundary). An event without an ID is dropped: it's the key of the recent-event rows.
 */
function parseAuditEvent(value: unknown): AuditEvent[] {
  if (!isRecord(value)) return [];
  const id = text(value["id"]);
  if (!id) return [];
  const action = part(value["action"]);
  const actor = part(value["actor"]);
  const token = part(actor["token"]);
  const raw = part(value["raw"]);
  const status = raw["status_code"];
  return [
    {
      id,
      action: { time: text(action["time"]), result: text(action["result"]), description: text(action["description"]), type: text(action["type"]) },
      actor: {
        id: text(actor["id"]),
        context: text(actor["context"]),
        ip_address: text(actor["ip_address"]),
        type: text(actor["type"]),
        email: text(actor["email"]),
        token: { id: text(token["id"]), name: text(token["name"]) },
      },
      raw: {
        cf_ray_id: text(raw["cf_ray_id"]),
        method: text(raw["method"]),
        status_code: typeof status === "number" && Number.isInteger(status) ? status : undefined,
        uri: text(raw["uri"]),
        user_agent: text(raw["user_agent"]),
      },
    },
  ];
}

export interface UsageSyncResult {
  ok: boolean;
  error: string | null;
  httpStatus: number | null;
  partial: boolean;
  events: number;
}

const floorHour = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS;

export async function syncUsage(db: D1Database, api: CloudflareClient, accountId: string, now = Date.now()): Promise<UsageSyncResult> {
  const previous = await db
    .prepare("SELECT synced_through, actors_backfilled, oauth_backfilled FROM usage_sync WHERE account_id = ?")
    .bind(accountId)
    .first<{ synced_through: string | null; actors_backfilled: number; oauth_backfilled: number }>();
  // Decisions 57 and 63: the first sync after migration 0006 (token owners) or 0007 (OAuth sign-ins) rereads the whole
  // 7-day window once, so the new data is complete at once. Rewriting the usage hours it already has is harmless.
  const backfill = Boolean(previous?.synced_through) && (!previous?.actors_backfilled || !previous?.oauth_backfilled);
  const start = Math.max(previous?.synced_through && !backfill ? Date.parse(previous.synced_through) : 0, floorHour(now - 7 * DAY));
  const end = floorHour(now - LAG_MS);
  // synced_through only moves forward: a backfill that stops at its page budget leaves the newer position in place.
  const record = (result: UsageSyncResult, through: number | null, backfilled: boolean) =>
    db
      .prepare(
        `INSERT INTO usage_sync (account_id, synced_through, ok, error, http_status, partial, updated_at, actors_backfilled, oauth_backfilled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_id) DO UPDATE SET
           synced_through = CASE
             WHEN excluded.synced_through IS NULL THEN usage_sync.synced_through
             WHEN usage_sync.synced_through IS NULL OR excluded.synced_through > usage_sync.synced_through THEN excluded.synced_through
             ELSE usage_sync.synced_through END,
           ok = excluded.ok, error = excluded.error, http_status = excluded.http_status, partial = excluded.partial, updated_at = excluded.updated_at,
           actors_backfilled = MAX(usage_sync.actors_backfilled, excluded.actors_backfilled),
           oauth_backfilled = MAX(usage_sync.oauth_backfilled, excluded.oauth_backfilled)`,
      )
      .bind(
        accountId,
        through === null ? null : nowIso(through),
        result.ok ? 1 : 0,
        result.error,
        result.httpStatus,
        result.partial ? 1 : 0,
        nowIso(now),
        // A new account starts from the full window anyway, so it never needs the backfill.
        backfilled || !previous?.synced_through ? 1 : 0,
        backfilled || !previous?.synced_through ? 1 : 0,
      );

  if (end <= start) {
    const result = { ok: true, error: null, httpStatus: null, partial: false, events: 0 };
    await record(result, null, false).run();
    return result;
  }

  const events: AuditEvent[] = [];
  let partialAt: number | null = null;
  try {
    let cursor: string | undefined;
    for (let page = 1; ; page++) {
      const params = new URLSearchParams({
        since: nowIso(start),
        before: nowIso(end),
        limit: String(PAGE_SIZE),
        actor_context: "api_token",
        direction: "asc",
      });
      params.append("actor_context", "oauth");
      if (cursor) params.set("cursor", cursor);
      const body = await api.get<unknown>(`/accounts/${accountId}/logs/audit?${params}`);
      const received: unknown[] = Array.isArray(body.result) ? body.result : [];
      const batch = received.flatMap(parseAuditEvent);
      events.push(...batch);
      cursor = text(body.result_info?.cursor);
      if (!cursor || received.length === 0) break;
      if (page >= PAGE_BUDGET) {
        partialAt = Date.parse(batch[batch.length - 1]?.action.time ?? "") || end;
        break;
      }
    }
  } catch (error) {
    const e = error instanceof CloudflareApiError ? error : new CloudflareApiError(String(error), null);
    const result = { ok: false, error: e.message, httpStatus: e.status, partial: false, events: 0 };
    await record(result, null, false).run();
    return result;
  }

  // Stop at the last whole hour read. If one hour alone exceeds the budget, keep what was read and move on.
  let through = end;
  if (partialAt !== null) through = floorHour(partialAt) > start ? floorHour(partialAt) : start + HOUR_MS;
  // Events by an API token inside the window, with the token ID and time pulled out once.
  const used = events.flatMap((e) => {
    const token = e.actor?.token?.id;
    const ms = Date.parse(e.action?.time ?? "");
    // Normalized, so string comparisons and MAX() on times are correct whatever precision the API returns.
    return token && Number.isFinite(ms) && ms >= start && ms < through ? [{ e, token, at: nowIso(ms) }] : [];
  });

  const hourly = new Map<string, { token: string; hour: string; ip: string; client: string; requests: number; errors: number; lastAt: string }>();
  const recent = new Map<string, { e: AuditEvent; at: string }[]>();
  // The newest event per token says who owns it (decision 57).
  const actors = new Map<string, { type: string | null; email: string | null; name: string | null; at: string }>();
  for (const { e, token, at } of used) {
    const actor = actors.get(token);
    if (!actor || at > actor.at) {
      actors.set(token, {
        type: e.actor?.type ?? actor?.type ?? null,
        email: e.actor?.email?.toLowerCase() ?? actor?.email ?? null,
        name: e.actor?.token?.name ?? actor?.name ?? null,
        at,
      });
    }
    const hour = nowIso(floorHour(Date.parse(at)));
    const ip = e.actor?.ip_address ?? "";
    const client = clientFromUserAgent(e.raw?.user_agent) ?? "";
    const failed = (e.raw?.status_code ?? 0) >= 400 || (e.action?.result !== undefined && e.action.result !== "success");
    const key = `${token}|${hour}|${ip}|${client}`;
    const row = hourly.get(key) ?? { token, hour, ip, client, requests: 0, errors: 0, lastAt: at };
    row.requests++;
    if (failed) row.errors++;
    if (at > row.lastAt) row.lastAt = at;
    hourly.set(key, row);
    const list = recent.get(token) ?? [];
    list.push({ e, at });
    recent.set(token, list);
  }

  const statements: D1PreparedStatement[] = [
    db.prepare("DELETE FROM token_usage_hourly WHERE account_id = ? AND hour >= ? AND hour < ?").bind(accountId, nowIso(start), nowIso(through)),
    ...oauthStatements(db, accountId, events, start, through),
  ];
  const rows = [...hourly.values()];
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    const chunk = rows.slice(i, i + ROWS_PER_INSERT);
    statements.push(
      db
        .prepare(
          `INSERT INTO token_usage_hourly (token_id, account_id, hour, ip, client, requests, errors, last_at) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
        )
        .bind(...chunk.flatMap((r) => [r.token, accountId, r.hour, r.ip, r.client, r.requests, r.errors, r.lastAt])),
    );
  }
  for (const [token, list] of recent) {
    for (const { e, at } of list.slice(-RECENT_PER_TOKEN)) {
      statements.push(
        db
          .prepare(
            "INSERT OR IGNORE INTO token_usage_events (id, token_id, account_id, at, ip, method, path, status, ray_id, user_agent, action, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            e.id,
            token,
            accountId,
            at,
            e.actor?.ip_address ?? null,
            e.raw?.method ?? null,
            (e.raw?.uri ?? "").slice(0, 500) || null,
            e.raw?.status_code ?? null,
            e.raw?.cf_ray_id ?? null,
            (e.raw?.user_agent ?? "").slice(0, 300) || null,
            (e.action?.description ?? "").slice(0, 200) || null,
            e.action?.result ?? null,
          ),
      );
    }
  }
  for (const [token, actor] of actors) {
    statements.push(
      db
        .prepare(
          `INSERT INTO token_actors (token_id, account_id, actor_type, actor_email, token_name, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (token_id, account_id) DO UPDATE SET
             actor_type = COALESCE(excluded.actor_type, token_actors.actor_type),
             actor_email = COALESCE(excluded.actor_email, token_actors.actor_email),
             token_name = COALESCE(excluded.token_name, token_actors.token_name),
             last_seen_at = MAX(excluded.last_seen_at, token_actors.last_seen_at)`,
        )
        .bind(token, accountId, actor.type, actor.email, actor.name, actor.at),
    );
  }
  const keepFrom = nowIso(now - USAGE_KEEP_MS);
  statements.push(
    db.prepare("DELETE FROM token_actors WHERE last_seen_at < ?").bind(keepFrom),
    db.prepare(
      `DELETE FROM token_usage_events WHERE id IN (
         SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY token_id ORDER BY at DESC) AS rn FROM token_usage_events) WHERE rn > ${RECENT_PER_TOKEN})`,
    ),
    db.prepare("DELETE FROM token_usage_events WHERE at < ?").bind(keepFrom),
    db.prepare("DELETE FROM token_usage_hourly WHERE hour < ?").bind(keepFrom),
    db.prepare(
      `DELETE FROM oauth_events WHERE id IN (
         SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY account_id, user_id ORDER BY at DESC) AS rn FROM oauth_events) WHERE rn > ${RECENT_PER_TOKEN})`,
    ),
    db.prepare("DELETE FROM oauth_events WHERE at < ?").bind(keepFrom),
    db.prepare("DELETE FROM oauth_activity_hourly WHERE hour < ?").bind(keepFrom),
    db.prepare("DELETE FROM oauth_users WHERE last_seen_at < ?").bind(keepFrom),
  );
  const result = { ok: true, error: null, httpStatus: null, partial: partialAt !== null, events: used.length };
  // A backfill counts as done even when it stopped at its page budget, so a busy account doesn't repeat it forever.
  statements.push(record(result, through, backfill));
  // One batch is one transaction: the rows and the new sync position are saved together or not at all.
  await db.batch(statements);
  return result;
}

/**
 * Decision 63: the OAuth events in the synced hours, as rows for oauth_activity_hourly, each person's email and last
 * request (oauth_users), and their newest changes (oauth_events). The hours are replaced, like token usage.
 */
function oauthStatements(db: D1Database, accountId: string, events: AuditEvent[], start: number, through: number): D1PreparedStatement[] {
  const hourly = new Map<string, { user: string; hour: string; ip: string; client: string; requests: number; changes: number; errors: number; lastAt: string }>();
  const users = new Map<string, { email: string | null; emailAt: string; lastAt: string }>();
  const changes = new Map<string, { e: AuditEvent; at: string }[]>();
  for (const e of events) {
    const user = e.actor?.id;
    const ms = Date.parse(e.action?.time ?? "");
    if (e.actor?.context !== "oauth" || !user || !Number.isFinite(ms) || ms < start || ms >= through) continue;
    const at = nowIso(ms);
    const hour = nowIso(floorHour(ms));
    const ip = e.actor.ip_address ?? "";
    const client = clientFromUserAgent(e.raw?.user_agent) ?? "";
    const changed = CHANGE_TYPES.has(e.action?.type ?? "");
    const failed = (e.raw?.status_code ?? 0) >= 400 || (e.action?.result !== undefined && e.action.result !== "success");
    const key = `${user}|${hour}|${ip}|${client}`;
    const row = hourly.get(key) ?? { user, hour, ip, client, requests: 0, changes: 0, errors: 0, lastAt: at };
    row.requests++;
    if (changed) row.changes++;
    if (failed) row.errors++;
    if (at > row.lastAt) row.lastAt = at;
    hourly.set(key, row);
    // Not every event has the email, so the newest one that does wins.
    const email = e.actor.email?.toLowerCase() ?? null;
    const known = users.get(user) ?? { email: null, emailAt: "", lastAt: at };
    if (email && at >= known.emailAt) {
      known.email = email;
      known.emailAt = at;
    }
    if (at > known.lastAt) known.lastAt = at;
    users.set(user, known);
    if (changed) changes.set(user, [...(changes.get(user) ?? []), { e, at }]);
  }

  const statements: D1PreparedStatement[] = [
    db.prepare("DELETE FROM oauth_activity_hourly WHERE account_id = ? AND hour >= ? AND hour < ?").bind(accountId, nowIso(start), nowIso(through)),
  ];
  const rows = [...hourly.values()];
  for (let i = 0; i < rows.length; i += OAUTH_ROWS_PER_INSERT) {
    const chunk = rows.slice(i, i + OAUTH_ROWS_PER_INSERT);
    statements.push(
      db
        .prepare(
          `INSERT INTO oauth_activity_hourly (account_id, user_id, hour, ip, client, requests, changes, errors, last_at) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
        )
        .bind(...chunk.flatMap((r) => [accountId, r.user, r.hour, r.ip, r.client, r.requests, r.changes, r.errors, r.lastAt])),
    );
  }
  for (const [user, u] of users) {
    statements.push(
      db
        .prepare(
          `INSERT INTO oauth_users (account_id, user_id, email, last_seen_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (account_id, user_id) DO UPDATE SET
             email = COALESCE(excluded.email, oauth_users.email),
             last_seen_at = MAX(excluded.last_seen_at, oauth_users.last_seen_at)`,
        )
        .bind(accountId, user, u.email, u.lastAt),
    );
  }
  for (const [user, list] of changes) {
    for (const { e, at } of list.slice(-RECENT_PER_TOKEN)) {
      statements.push(
        db
          .prepare(
            "INSERT OR IGNORE INTO oauth_events (id, account_id, user_id, at, ip, method, path, status, user_agent, action, action_type, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            e.id,
            accountId,
            user,
            at,
            e.actor?.ip_address ?? null,
            e.raw?.method ?? null,
            (e.raw?.uri ?? "").slice(0, 500) || null,
            e.raw?.status_code ?? null,
            (e.raw?.user_agent ?? "").slice(0, 300) || null,
            (e.action?.description ?? "").slice(0, 200) || null,
            e.action?.type ?? null,
            e.action?.result ?? null,
          ),
      );
    }
  }
  return statements;
}
