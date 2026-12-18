// Alert history and retrying failed deliveries (spec 5.3).
import { Hono } from "hono";
import type { AlertsResponse } from "../../shared/api.ts";
import { deliverDigests } from "../alerts/deliver.ts";
import type { AppEnv } from "../http.ts";
import { RETRY_WINDOW_MS, audit, nowIso, parseJson } from "../lib.ts";
import { ALERT_SELECT, deliveriesFor, toAlertRow, type AlertDbRow } from "../views.ts";

const PER_PAGE = 50;
const ALERT_STATUSES = new Set(["failed", "partial", "sent", "pending", "skipped"]);

export const alertRoutes = new Hono<AppEnv>();

alertRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const status = c.req.query("status") ?? "all";
  const channel = c.req.query("channel") ?? "";
  const credential = c.req.query("credential") ?? "";
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") ?? "1") || 1);

  // Only fixed SQL fragments are joined here; every value is bound.
  const where: string[] = [];
  const binds: unknown[] = [];
  if (status === "all" || !ALERT_STATUSES.has(status)) where.push("status <> 'skipped'");
  else {
    where.push("status = ?");
    binds.push(status);
  }
  if (channel) {
    where.push("EXISTS (SELECT 1 FROM alert_deliveries d WHERE d.alert_id = x.id AND d.channel_id = ?)");
    binds.push(channel);
  }
  if (credential) {
    where.push("credential_id = ?");
    binds.push(credential);
  }
  if (q) {
    where.push(
      "(LOWER(COALESCE(json_extract(subject, '$.name'), '') || ' ' || COALESCE(json_extract(subject, '$.scopeLabel'), '') || ' ' || COALESCE(json_extract(subject, '$.label'), '')) LIKE ?)",
    );
    binds.push(`%${q.replace(/[%_]/g, "")}%`);
  }
  const filtered = `SELECT * FROM (${ALERT_SELECT}) x WHERE ${where.join(" AND ")}`;
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM (${filtered})`).bind(...binds).first<number>("n")) ?? 0;
  const rows = (
    await db
      .prepare(`${filtered} ORDER BY created_at DESC, id DESC LIMIT ${PER_PAGE} OFFSET ?`)
      .bind(...binds, (page - 1) * PER_PAGE)
      .all<AlertDbRow>()
  ).results;
  const deliveries = await deliveriesFor(db, rows.map((r) => r.id));
  const credentialIds = rows.map((r) => r.credential_id).filter(Boolean);
  const removed = new Set(
    (
      await db
        .prepare("SELECT id FROM credentials WHERE removed_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(credentialIds))
        .all<{ id: string }>()
    ).results.map((r) => r.id),
  );
  const failedCount = await db
    .prepare(
      `SELECT COUNT(DISTINCT a.id) AS n FROM alerts a JOIN alert_deliveries d ON d.alert_id = a.id
       WHERE d.status = 'failed' AND d.gave_up = 0 AND a.skip_reason IS NULL AND a.created_at >= ?`,
    )
    .bind(nowIso(now - RETRY_WINDOW_MS))
    .first<number>("n");
  const channels = (
    await db
      .prepare(
        `SELECT id, name, deleted_at FROM channels
         WHERE deleted_at IS NULL OR id IN (SELECT DISTINCT channel_id FROM alert_deliveries) ORDER BY deleted_at IS NOT NULL, name`,
      )
      .all<{ id: string; name: string; deleted_at: string | null }>()
  ).results;
  let credentialInfo: AlertsResponse["credential"] = null;
  if (credential) {
    const row = await db.prepare("SELECT name FROM credentials WHERE id = ?").bind(credential).first<{ name: string | null }>();
    const fromAlert = rows[0] ? parseJson<{ name?: string }>(rows[0].subject, {}).name : undefined;
    credentialInfo = { id: credential, name: row?.name ?? fromAlert ?? credential };
  }

  const response: AlertsResponse = {
    items: rows.map((r) => toAlertRow(r, deliveries.get(r.id) ?? [], now, removed)),
    total,
    page,
    perPage: PER_PAGE,
    failedCount: failedCount ?? 0,
    channels: channels.map((ch) => ({ id: ch.id, name: ch.name, deleted: Boolean(ch.deleted_at) })),
    credential: credentialInfo,
  };
  return c.json(response);
});

alertRoutes.post("/retry", async (c) => {
  const me = c.get("me");
  const outcome = await deliverDigests(c.env.DB, c.env, "manual-retry", nowIso(), true, undefined, c.get("log"));
  await audit(c.env.DB, c.get("log"), { actor: me.email, action: "alerts.retry", target: null, detail: outcome });
  return c.json({ attempted: outcome.attempted, sent: outcome.sent, failed: outcome.failed });
});
