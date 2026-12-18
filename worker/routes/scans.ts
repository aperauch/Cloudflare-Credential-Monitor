// Scan now and scan run details (spec 4.3, 5.7). Scan now is the one write viewers can make (decision 1).
import { Hono } from "hono";
import type { ScanRunDetail } from "../../shared/api.ts";
import { TYPE_PAGES } from "../../shared/labels.ts";
import type { AppEnv } from "../http.ts";
import { HttpError, audit, isRecord } from "../lib.ts";
import { toRunSummary, type RunDbRow } from "../runs.ts";
import { claimRun, runScan } from "../scan/run.ts";

const ERRORS_SHOWN = 200;

interface ScanErrorDbRow {
  source_id: string;
  source_label: string;
  scope: string;
  resource: string;
  http_status: number | null;
  message: string;
  hint: string;
  secret_name: string;
}

export const scanRoutes = new Hono<AppEnv>();

scanRoutes.post("/", async (c) => {
  const me = c.get("me");
  // Decision 45: `scope` is a type page slug for a scan of only that page's credentials; omitted scans everything.
  // An empty body is a full scan.
  const body: unknown = await c.req.json().catch(() => ({}));
  const raw = isRecord(body) ? body["scope"] : undefined;
  const scope = raw === undefined || raw === null ? null : String(raw);
  if (scope !== null && !TYPE_PAGES.some((p) => p.slug === scope)) throw new HttpError(400, "bad_scope", "Unknown scan scope.");
  const id = await claimRun(c.env.DB, { trigger: "manual", triggeredBy: me.email, scope });
  await audit(c.env.DB, c.get("log"), { actor: me.email, action: "scan.manual", target: id, ...(scope ? { detail: { scope } } : {}) });
  const scan = runScan(c.env, id, scope, c.get("log").child({ run_id: id, trigger: "manual" }));
  // If the browser disconnects, the scan still gets time to finish (spec 4.3).
  c.executionCtx.waitUntil(scan);
  return c.json(await scan);
});

scanRoutes.get("/:id", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const run = await db.prepare("SELECT * FROM scan_runs WHERE id = ?").bind(id).first<RunDbRow>();
  if (!run) throw new HttpError(404, "not_found", "Scan run not found");
  const errors = await db.prepare("SELECT * FROM scan_errors WHERE run_id = ? ORDER BY seq LIMIT ?").bind(id, ERRORS_SHOWN).all<ScanErrorDbRow>();
  const response: ScanRunDetail = {
    ...toRunSummary(run),
    errors: errors.results.map((e) => ({
      sourceId: e.source_id,
      sourceLabel: e.source_label,
      scope: e.scope,
      resource: e.resource,
      httpStatus: e.http_status,
      message: e.message,
      hint: e.hint,
      // Dashboard sources (decision 56) have no Worker secret and store an empty name.
      secretName: e.secret_name || null,
    })),
    errorsTruncated: run.error_count > ERRORS_SHOWN,
  };
  return c.json(response);
});
