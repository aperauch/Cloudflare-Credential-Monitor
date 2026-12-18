import type { ContentfulStatusCode } from "hono/utils/http-status";
import { HOUR_MS, nextCronSlot, normalizeThresholds, type Thresholds } from "../shared/credentials.ts";
import { logIdentity, type Logger } from "./log.ts";

export interface SourceConfig {
  id: string;
  kind: "account" | "user";
  label?: string;
  accountId?: string;
  /** The Worker secret that holds the token. Empty for dashboard sources, whose token is in D1 (decision 56). */
  secret: string;
  /** "config": SCAN_SOURCES. "dashboard": a user token added on the Sources page. */
  origin: "config" | "dashboard";
  /** Dashboard sources: who added the token, and the owner's Cloudflare email. */
  added?: { by: string; at: string };
  ownerEmail?: string;
}

/** Thrown by route handlers; turned into the 13.2 error shape. */
export class HttpError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  readonly fields: Record<string, string> | undefined;
  readonly extra: Record<string, unknown> | undefined;
  /** Response headers, for example `Retry-After` on a 429. */
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: ContentfulStatusCode,
    code: string,
    message: string,
    fields?: Record<string, string>,
    extra?: Record<string, unknown>,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.extra = extra;
    this.headers = headers;
  }
}

export const validation = (fields: Record<string, string>, message = "Check the highlighted fields.") =>
  new HttpError(422, "validation", message, fields);

export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();
export const DAY = 86_400_000;
export const RETRY_WINDOW_MS = 7 * DAY;

export function nextScheduledAt(ms = Date.now()): string {
  // The cron fires on the slot itself; a scan that's due "now" is reported as the next slot.
  return nowIso(nextCronSlot(ms + 1));
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** A plain JSON object (not null or an array), so its fields can be read and checked one by one. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function randomId(prefix: string, length = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const b of bytes) out += ALPHABET[b % 32];
  return `${prefix}_${out}`;
}

/** Stable, URL-safe ID from a string key. */
export async function stableId(prefix: string, key: string, length = 16): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[(digest[i] ?? 0) % 32];
  return `${prefix}_${out}`;
}

/** Scan run IDs sort by start time: run_20261210T180000_ABCD. */
export function runId(ms = Date.now()): string {
  const stamp = new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15);
  return `${randomId("run", 4).replace("run_", `run_${stamp}_`)}`;
}

export function parseSources(raw: unknown): SourceConfig[] {
  const value = typeof raw === "string" ? parseJson<unknown>(raw, []) : raw;
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): SourceConfig[] => {
    if (!isRecord(item)) return [];
    const { id, secret, kind: rawKind, label, accountId } = item;
    if (typeof id !== "string" || typeof secret !== "string") return [];
    // `usr_` is reserved for dashboard user tokens (decision 56).
    if (id.startsWith("usr_")) return [];
    const kind = rawKind === "user" ? "user" : "account";
    if (kind === "account" && typeof accountId !== "string") return [];
    return [
      {
        id,
        kind,
        ...(typeof label === "string" ? { label } : {}),
        ...(typeof accountId === "string" ? { accountId } : {}),
        secret,
        origin: "config",
      },
    ];
  });
}

/** Sources in SCAN_SOURCES only. Use `allSources()` (worker/sources.ts) to include the ones added on the Sources page. */
export function sourcesFromEnv(env: Env): SourceConfig[] {
  return parseSources(env.SCAN_SOURCES);
}

/**
 * Reads a string binding by name: the secrets named in SCAN_SOURCES, and the optional email variables (decision 58:
 * a deployment without Cloudflare Email Service leaves ALERT_FROM out). These are the dynamic env lookups.
 */
export function secretValue(env: Env, name: string): string | undefined {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function adminEmails(env: Env): Set<string> {
  const raw = env.ADMIN_EMAILS;
  return new Set(
    raw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

export interface StoredSettings {
  thresholds: Thresholds;
  sourceFailureAlerts: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
}

export async function loadSettings(db: D1Database): Promise<StoredSettings> {
  const rows = await db.prepare("SELECT key, value, updated_by, updated_at FROM settings WHERE key IN ('thresholds', 'sourceFailureAlerts')").all<{
    key: string;
    value: string;
    updated_by: string | null;
    updated_at: string | null;
  }>();
  const byKey = new Map(rows.results.map((r) => [r.key, r]));
  const latest = rows.results.filter((r) => r.updated_at).sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""))[0];
  return {
    // Older settings have fewer groups (decisions 41 and 46); normalizeThresholds fills in the rest.
    thresholds: normalizeThresholds(parseJson<Partial<Thresholds> & { uploadedCertificates?: number[] }>(byKey.get("thresholds")?.value, {})),
    sourceFailureAlerts: parseJson(byKey.get("sourceFailureAlerts")?.value, true),
    updatedBy: latest?.updated_by ?? null,
    updatedAt: latest?.updated_at ?? null,
  };
}

/** One `audit_log` row: an admin change, a manual scan, a user token added or removed, or a system action. */
export interface AuditEntry {
  /** The signed-in email, or "system". */
  actor: string;
  action: string;
  target: string | null;
  detail?: unknown;
}

/** The audit row as a statement, for writing in the same batch as the change. Call `logAudit()` after the batch. */
export function auditStatement(db: D1Database, entry: AuditEntry, at = nowIso()): D1PreparedStatement {
  return db
    .prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(at, entry.actor, entry.action, entry.target, entry.detail === undefined ? null : JSON.stringify(entry.detail));
}

/**
 * Every privileged action and configuration change is also a structured log event, so Workers Logs
 * show what `audit_log` records. The detail stays in D1 only, because it can hold names, notes, and addresses, and
 * emails are left out of the log: a person is the request logger's `user_id`, an admin added or removed `email`.
 */
export function logAudit(log: Logger, entry: AuditEntry): void {
  log.info("audit_event", { action: entry.action, actor: logIdentity(entry.actor, "user"), target: logIdentity(entry.target, "email") });
}

export async function audit(db: D1Database, log: Logger, entry: AuditEntry): Promise<void> {
  await auditStatement(db, entry).run();
  logAudit(log, entry);
}

const TEST_LIMIT = 20;
const TEST_WINDOW_MS = 10 * 60 * 1000;

/**
 * Tests send real messages to any address an admin types, and Microsoft 365 has no recipient allowlist (decision 58),
 * so each admin gets 20 tests per 10 minutes, channel and email delivery tests together. Counted from `audit_log`
 * rather than the Rate Limiting binding, whose periods are 10 or 60 seconds and counted per location (decision 59).
 */
export async function limitTests(db: D1Database, actor: string, log: Logger): Promise<void> {
  const now = Date.now();
  const row = await db
    .prepare("SELECT COUNT(*) AS n, MIN(at) AS oldest FROM audit_log WHERE at >= ? AND actor = ? AND action IN ('channel.test', 'settings.email.test')")
    .bind(nowIso(now - TEST_WINDOW_MS), actor)
    .first<{ n: number; oldest: string | null }>();
  if ((row?.n ?? 0) < TEST_LIMIT) return;
  // When the oldest counted test leaves the window (the Retry-After on a 429).
  const oldest = row?.oldest ? Date.parse(row.oldest) : now;
  const retryAfter = Math.max(1, Math.ceil((oldest + TEST_WINDOW_MS - now) / 1000));
  // A countable signal for rate-limit triggers (a security metric).
  log.warn("rate_limited", { limit: TEST_LIMIT, window_s: TEST_WINDOW_MS / 1000, retry_after_s: retryAfter });
  throw new HttpError(
    429,
    "too_many_tests",
    `You've sent ${TEST_LIMIT} tests in the last 10 minutes. Wait a few minutes, then try again.`,
    undefined,
    undefined,
    { "Retry-After": String(retryAfter) },
  );
}

/** db.batch() with one result per statement, checked, so callers can destructure them by position. */
export async function batchResults<const T extends readonly D1PreparedStatement[]>(
  db: D1Database,
  statements: T,
): Promise<{ -readonly [K in keyof T]: D1Result }> {
  const results = await db.batch([...statements]);
  if (results.length !== statements.length) throw new Error(`D1 returned ${results.length} results for ${statements.length} statements`);
  return results as { -readonly [K in keyof T]: D1Result };
}

/** Runs statements in D1 batches small enough for one round trip each. */
export async function batch(db: D1Database, statements: D1PreparedStatement[], size = 50): Promise<void> {
  for (let i = 0; i < statements.length; i += size) {
    await db.batch(statements.slice(i, i + size));
  }
}

export const HEARTBEAT_STALE_MS = 30_000;
export const STALE_AFTER_MS = 13 * HOUR_MS;
