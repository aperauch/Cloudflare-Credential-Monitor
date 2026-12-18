// The signed-in user, app status (header, sidebar, banners), and the Overview (spec 13.2).
import { Hono } from "hono";
import type { StatusResponse } from "../../shared/api.ts";
import { NEEDS_ACTION } from "../../shared/credentials.ts";
import { TYPE_PAGES } from "../../shared/labels.ts";
import type { AppEnv } from "../http.ts";
import { RETRY_WINDOW_MS, STALE_AFTER_MS, loadSettings, nextScheduledAt, nowIso } from "../lib.ts";
import { overview } from "../overview.ts";
import { toRunSummary, type RunDbRow } from "../runs.ts";
import { allSources } from "../sources.ts";
import { sourceStates } from "../state.ts";
import { CREDENTIAL_SELECT, toCredentialRow, type CredentialDbRow } from "../views.ts";
import { recordSignIn } from "./admins.ts";

export const statusRoutes = new Hono<AppEnv>();

statusRoutes.get("/me", async (c) => {
  const me = c.get("me");
  await recordSignIn(c.env.DB, me.email);
  return c.json(me);
});

statusRoutes.get("/status", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const runs = (await db.prepare("SELECT * FROM scan_runs ORDER BY started_at DESC LIMIT 100").all<RunDbRow>()).results.map((r) => toRunSummary(r, now));
  const running = runs.find((r) => r.status === "running") ?? null;
  const finished = runs.filter((r) => r.status !== "running");
  const lastRun = finished.find((r) => r.scope === null) ?? null;
  const pageRuns = Object.fromEntries(TYPE_PAGES.map((p) => [p.slug, finished.find((r) => r.scope === null || r.scope === p.slug) ?? null]));
  const lastSuccessfulAt =
    (await db.prepare("SELECT MAX(finished_at) AS at FROM scan_runs WHERE status IN ('succeeded', 'partial') AND scope IS NULL").first<string | null>("at")) ??
    null;
  const configured = await allSources(c.env);
  const states = await sourceStates(db);
  const settings = await loadSettings(db);
  const rows = (await db.prepare(`${CREDENTIAL_SELECT} WHERE c.removed_at IS NULL`).all<CredentialDbRow>()).results;
  const credentials = rows.map((r) => toCredentialRow(r, settings.thresholds, now, new Set()));
  const scopes = new Map<string, StatusResponse["scopes"][number]>();
  for (const cred of credentials) scopes.set(`${cred.scope.kind}:${cred.scope.id}`, cred.scope);
  const enabledChannels = await db.prepare("SELECT COUNT(*) AS n FROM channels WHERE enabled = 1 AND deleted_at IS NULL").first<number>("n");
  const failedAlerts = await db
    .prepare(
      `SELECT COUNT(DISTINCT a.id) AS n FROM alerts a JOIN alert_deliveries d ON d.alert_id = a.id
       WHERE d.status = 'failed' AND d.gave_up = 0 AND a.skip_reason IS NULL AND a.created_at >= ?`,
    )
    .bind(nowIso(now - RETRY_WINDOW_MS))
    .first<number>("n");

  const response: StatusResponse = {
    now: nowIso(now),
    lastRun,
    running,
    pageRuns,
    lastSuccessfulAt,
    nextScheduledAt: nextScheduledAt(now),
    stale: lastSuccessfulAt !== null && now - Date.parse(lastSuccessfulAt) > STALE_AFTER_MS,
    failedSources: configured.flatMap((s) => {
      const state = states.get(s.id);
      if (!state || (state.status !== "failing" && state.status !== "partial")) return [];
      return [{ id: s.id, label: s.label ?? state.parsed.label ?? s.secret, error: state.parsed.lastError?.message ?? "Scan failed" }];
    }),
    sourcesConfigured: configured.length,
    enabledChannels: enabledChannels ?? 0,
    failedAlerts: failedAlerts ?? 0,
    typeCounts: credentials.reduce<StatusResponse["typeCounts"]>((acc, x) => {
      const entry = acc[x.type] ?? { total: 0, needsAction: 0 };
      entry.total++;
      if (!x.muted && NEEDS_ACTION.has(x.status)) entry.needsAction++;
      acc[x.type] = entry;
      return acc;
    }, {}),
    counts: {
      needsAction: credentials.filter((x) => !x.muted && NEEDS_ACTION.has(x.status)).length,
      noExpiry: credentials.filter((x) => !x.muted && x.status === "no_expiry").length,
      muted: credentials.filter((x) => x.muted).length,
      all: credentials.length,
    },
    scopes: [...scopes.values()].sort((a, b) => a.kind.localeCompare(b.kind) || (a.label ?? a.id).localeCompare(b.label ?? b.id)),
  };
  return c.json(response);
});

statusRoutes.get("/overview", async (c) =>
  c.json(await overview(c.env.DB, c.env, { from: c.req.query("from"), to: c.req.query("to"), offset: c.req.query("offset") })),
);
