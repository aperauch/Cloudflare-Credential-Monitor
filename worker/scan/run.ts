// runScan (spec 4.2, 4.3, 14 phase 4): one run reads every source in parallel (a failing source can't stop the
// others), stores per-resource results, creates alerts, and sends digests. A heartbeat marks the run alive.
import type { ScanRunSummary } from "../../shared/api.ts";
import { deliverDigests } from "../alerts/deliver.ts";
import { evaluateAlerts } from "../alerts/evaluate.ts";
import { DAY, HEARTBEAT_STALE_MS, HttpError, audit, batchResults, loadSettings, nowIso, runId, secretValue, type SourceConfig } from "../lib.ts";
import { createLogger, type Logger } from "../log.ts";
import { seedDefaults } from "../seed.ts";
import { toRunSummary, type RunDbRow } from "../runs.ts";
import { allSources, storedTokens } from "../sources.ts";
import { collectSource, resourcesForScope, sourceInScope, type SourceScan } from "./collect.ts";
import { CloudflareClient, mapLimit } from "./cloudflare.ts";
import { retireRemovedSources, retireSourceStatements, storeSource } from "./store.ts";
import { syncUsage } from "./usage.ts";

const HEARTBEAT_EVERY_MS = 5_000;
const SOURCE_CONCURRENCY = 6;

export async function activeRun(db: D1Database, now = Date.now()): Promise<RunDbRow | null> {
  return db
    .prepare("SELECT * FROM scan_runs WHERE status = 'running' AND heartbeat_at > ? ORDER BY started_at DESC LIMIT 1")
    .bind(nowIso(now - HEARTBEAT_STALE_MS))
    .first<RunDbRow>();
}

async function cleanup(db: D1Database): Promise<void> {
  const now = Date.now();
  const before = (days: number) => nowIso(now - days * DAY);
  await db.batch([
    db.prepare("DELETE FROM scan_errors WHERE run_id IN (SELECT id FROM scan_runs WHERE started_at < ?)").bind(before(90)),
    db.prepare("DELETE FROM scan_runs WHERE started_at < ?").bind(before(90)),
    db.prepare("DELETE FROM alert_deliveries WHERE alert_id IN (SELECT id FROM alerts WHERE created_at < ?)").bind(before(365)),
    db.prepare("DELETE FROM alerts WHERE created_at < ?").bind(before(365)),
    db.prepare("DELETE FROM mutes WHERE credential_id IN (SELECT id FROM credentials WHERE removed_at < ?)").bind(before(30)),
    db.prepare("DELETE FROM credentials WHERE removed_at < ?").bind(before(30)),
    db.prepare("DELETE FROM audit_log WHERE at < ?").bind(before(365)),
  ]);
}

export interface ScanOptions {
  trigger: "cron" | "manual";
  triggeredBy: string | null;
  /** Type page slug for a scoped scan (decision 45); null scans every credential. */
  scope?: string | null;
}

/** Starts a run. Throws 409 if another run is alive (fresh heartbeat). */
export async function claimRun(db: D1Database, options: ScanOptions): Promise<string> {
  const running = await activeRun(db);
  if (running) throw new HttpError(409, "scan_running", "A scan is already running.", undefined, { running: toRunSummary(running) });
  const id = runId();
  const now = nowIso();
  await db
    .prepare("INSERT INTO scan_runs (id, trigger, triggered_by, started_at, heartbeat_at, status, scope) VALUES (?, ?, ?, ?, ?, 'running', ?)")
    .bind(id, options.trigger, options.triggeredBy, now, now, options.scope ?? null)
    .run();
  // Two requests can pass the check at the same moment; the earliest run wins and the other gives up.
  const winner = await db
    .prepare("SELECT id FROM scan_runs WHERE status = 'running' AND heartbeat_at > ? ORDER BY started_at, id LIMIT 1")
    .bind(nowIso(Date.now() - HEARTBEAT_STALE_MS))
    .first<string>("id");
  if (winner !== id) {
    await db.prepare("DELETE FROM scan_runs WHERE id = ?").bind(id).run();
    const current = await activeRun(db);
    throw new HttpError(409, "scan_running", "A scan is already running.", undefined, { running: current ? toRunSummary(current) : null });
  }
  return id;
}

/** A source whose collector threw instead of returning its own errors. */
function crashedSource(source: SourceConfig, reason: unknown): SourceScan {
  const label = source.label ?? source.id;
  return {
    source,
    label,
    status: "failing",
    token: null,
    userEmail: null,
    scope: { kind: source.kind, id: source.accountId ?? source.id, label },
    resources: [],
    members: null,
    errors: [
      {
        sourceId: source.id,
        sourceLabel: label,
        scope: label,
        resource: "Scan",
        httpStatus: null,
        message: reason instanceof Error ? reason.message : String(reason),
        hint: "This looks like a bug in the scanner. Check the Worker logs.",
        secretName: source.secret,
      },
    ],
    error: { message: "Unexpected scanner error", httpStatus: null, hint: "Check the Worker logs." },
  };
}

/**
 * `scope` (decision 45): a type page slug reads only that page's resources from the sources that have them. The
 * source failure streak and "Last scanned" only move on full scans; alerts and digests run as usual.
 */
export async function runScan(env: Env, id: string, scope: string | null = null, log: Logger = createLogger({ run_id: id })): Promise<ScanRunSummary> {
  const db = env.DB;
  const started = Date.now();
  let lastBeat = Date.now();
  const beat = async () => {
    if (Date.now() - lastBeat < HEARTBEAT_EVERY_MS) return;
    lastBeat = Date.now();
    await db.prepare("UPDATE scan_runs SET heartbeat_at = ? WHERE id = ?").bind(nowIso(lastBeat), id).run();
  };

  try {
    await seedDefaults(db, env);
    const only = resourcesForScope(scope);
    const configured = await allSources(env);
    const sources = configured.filter((source) => sourceInScope(source, only));
    const stored = await storedTokens(db);
    // Dashboard user tokens can add up to MAX_DASHBOARD_SOURCES sources (decision 56), so they don't all run at once.
    const scans: SourceScan[] = await mapLimit(sources, SOURCE_CONCURRENCY, (source) =>
      collectSource(env, source, beat, only, stored).catch((error: unknown) => {
        log.error("source_scan_crashed", error, { source_id: source.id });
        return crashedSource(source, error);
      }),
    );

    let found = 0;
    let seq = 0;
    for (const scan of scans) {
      found += await storeSource(db, id, scan, seq, only);
      seq += scan.errors.length;
      await beat();
    }

    // Decision 56: a dashboard source removed while this scan ran was just stored again; retire it before alerts.
    const current = await allSources(env);
    const currentIds = new Set(current.map((s) => s.id));
    for (const gone of configured.filter((s) => s.origin === "dashboard" && !currentIds.has(s.id))) {
      await batchResults(db, retireSourceStatements(db, gone.id));
      log.info("source_retired", { source_id: gone.id, reason: "removed_during_scan" });
    }

    // Decision 55: sources taken out of SCAN_SOURCES retire their credentials before alerts are evaluated.
    if (scope === null) {
      for (const retired of await retireRemovedSources(db, current)) {
        log.info("source_retired", { source_id: retired.sourceId, credentials: retired.credentials });
        await audit(db, log, { actor: "system", action: "source.retire", target: retired.sourceId, detail: { credentials: retired.credentials } });
      }
    }

    // Token usage and OAuth sign-ins from audit logs (decisions 37 and 63). Optional: a source without Account Settings Read
    // just has no usage data.
    for (const scan of scope === null || scope === "account-tokens" ? scans : []) {
      const accountId = scan.source.accountId;
      if (scan.source.kind !== "account" || !accountId || !scan.token) continue;
      const secret = secretValue(env, scan.source.secret);
      if (!secret) continue;
      try {
        await syncUsage(db, new CloudflareClient(secret, beat), accountId);
      } catch (error) {
        log.error("usage_sync_failed", error, { source_id: scan.source.id, account_id: accountId });
      }
      await beat();
    }

    // Never-scanned sources with a missing secret don't affect the run (spec 4.2 "Run status").
    const previouslyScanned = new Set(
      (await db.prepare("SELECT source_id FROM source_state WHERE last_scanned_at IS NOT NULL").all<{ source_id: string }>()).results.map((r) => r.source_id),
    );
    const counted = scans.filter((s) => s.status !== "missing_secret" || previouslyScanned.has(s.source.id));
    const anyResourceOk = scans.some((s) => s.resources.some((r) => r.ok));
    const status = !anyResourceOk ? "failed" : counted.every((s) => s.status === "ok") ? "succeeded" : "partial";

    const settings = await loadSettings(db);
    const evaluation = await evaluateAlerts(db, id, settings.thresholds, settings.sourceFailureAlerts, log);
    await beat();
    const startedAt = (await db.prepare("SELECT started_at FROM scan_runs WHERE id = ?").bind(id).first<string>("started_at")) ?? nowIso();
    const delivery = await deliverDigests(db, env, id, startedAt, false, beat, log);
    await beat();
    await cleanup(db);

    await db
      .prepare("UPDATE scan_runs SET status = ?, finished_at = ?, heartbeat_at = ?, credentials_found = ?, alerts_sent = ?, error_count = ? WHERE id = ?")
      .bind(status, nowIso(), nowIso(), status === "failed" ? null : found, evaluation.created, seq, id)
      .run();
    log.info("scan_finished", {
      scope,
      status,
      sources: scans.length,
      credentials_found: found,
      alerts_created: evaluation.created,
      deliveries_attempted: delivery.attempted,
      deliveries_failed: delivery.failed,
      error_count: seq,
      duration_ms: Date.now() - started,
    });
  } catch (error) {
    log.error("scan_failed", error, { scope, duration_ms: Date.now() - started });
    await db
      .prepare("UPDATE scan_runs SET status = 'failed', finished_at = ?, heartbeat_at = ? WHERE id = ?")
      .bind(nowIso(), nowIso(), id)
      .run();
  }
  const row = await db.prepare("SELECT * FROM scan_runs WHERE id = ?").bind(id).first<RunDbRow>();
  if (!row) throw new Error(`Scan run ${id} disappeared before it finished`);
  return toRunSummary(row);
}
