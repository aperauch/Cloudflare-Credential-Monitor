import type { ScanRunSummary } from "../shared/api.ts";
import { HEARTBEAT_STALE_MS } from "./lib.ts";

export interface RunDbRow {
  id: string;
  trigger: "cron" | "manual";
  triggered_by: string | null;
  started_at: string;
  finished_at: string | null;
  heartbeat_at: string;
  status: "running" | "succeeded" | "partial" | "failed";
  credentials_found: number | null;
  alerts_sent: number | null;
  error_count: number;
  /** Type page slug for a scoped scan (decision 45); null scans every credential. */
  scope: string | null;
}

/** A running run whose heartbeat is more than 30 s old is Interrupted (spec 4.3). */
export function toRunSummary(row: RunDbRow, now = Date.now()): ScanRunSummary {
  const interrupted = row.status === "running" && Date.parse(row.heartbeat_at) < now - HEARTBEAT_STALE_MS;
  return {
    id: row.id,
    trigger: row.trigger,
    triggeredBy: row.triggered_by,
    startedAt: row.started_at,
    finishedAt: interrupted ? row.heartbeat_at : row.finished_at,
    status: interrupted ? "interrupted" : row.status,
    credentialsFound: row.credentials_found,
    alertsSent: row.alerts_sent,
    errorCount: row.error_count,
    scope: row.scope ?? null,
  };
}
