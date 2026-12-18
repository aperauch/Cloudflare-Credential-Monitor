// Credentials list and detail, mute and unmute (spec 5.1, 5.2, 5.6).
import { Hono } from "hono";
import type { CredentialsResponse, Mute } from "../../shared/api.ts";
import { readJson, type AppEnv, type Ctx } from "../http.ts";
import { DAY, HttpError, audit, loadSettings, nowIso, validation } from "../lib.ts";
import { scannerTokenIds } from "../state.ts";
import { usageContext, usageSummaries } from "../usage-views.ts";
import { CREDENTIAL_SELECT, toCredentialDetail, toCredentialRow, type CredentialDbRow } from "../views.ts";

const MAX_CREDENTIALS = 5_000;
const MUTE_REASONS: ReadonlySet<string> = new Set<Mute["reason"]>(["intentional", "unused", "planned", "exception", "other"]);

const isMuteReason = (value: unknown): value is Mute["reason"] => typeof value === "string" && MUTE_REASONS.has(value);

async function loadCredential(c: Ctx, id: string) {
  const db = c.env.DB;
  const row = await db.prepare(`${CREDENTIAL_SELECT} WHERE c.id = ?`).bind(id).first<CredentialDbRow>();
  if (!row) throw new HttpError(404, "not_found", "Credential not found");
  const settings = await loadSettings(db);
  return toCredentialDetail(db, row, settings.thresholds, Date.now(), await scannerTokenIds(db));
}

export const credentialRoutes = new Hono<AppEnv>();

credentialRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const settings = await loadSettings(db);
  const scanners = await scannerTokenIds(db);
  const rows = (
    await db.prepare(`${CREDENTIAL_SELECT} WHERE c.removed_at IS NULL ORDER BY c.expires_at IS NULL, c.expires_at LIMIT ?`).bind(MAX_CREDENTIALS + 1).all<CredentialDbRow>()
  ).results;
  const ctx = await usageContext(db);
  const usage = { ctx, summaries: ctx ? await usageSummaries(db, ctx) : new Map() };
  const response: CredentialsResponse = {
    items: rows.slice(0, MAX_CREDENTIALS).map((r) => toCredentialRow(r, settings.thresholds, now, scanners, usage)),
    truncated: rows.length > MAX_CREDENTIALS,
    generatedAt: nowIso(now),
    usageWindow: ctx ? { start: nowIso(ctx.start), end: nowIso(ctx.end) } : null,
  };
  return c.json(response);
});

credentialRoutes.get("/:id", async (c) => c.json(await loadCredential(c, c.req.param("id"))));

credentialRoutes.post("/:id/mute", async (c) => {
  const me = c.get("me");
  const id = c.req.param("id");
  const body = await readJson(c);
  const fields: Partial<Record<"reason" | "note" | "until", string>> = {};
  const reason = isMuteReason(body["reason"]) ? body["reason"] : null;
  const rawNote = body["note"];
  const note = typeof rawNote === "string" ? rawNote.trim() : "";
  if (!reason) fields.reason = "Choose a reason.";
  if (note.length > 280) fields.note = "Keep the note under 280 characters.";
  if (reason === "other" && !note) fields.note = "Add a note when the reason is Other.";
  let until: string | null = null;
  const rawUntil = body["until"];
  if (rawUntil !== null && rawUntil !== undefined) {
    const ms = typeof rawUntil === "string" ? Date.parse(rawUntil) : NaN;
    if (!Number.isFinite(ms) || ms <= Date.now() || ms > Date.now() + 366 * DAY) fields.until = "Choose a date within the next year.";
    else until = nowIso(ms);
  }
  if (!reason || Object.keys(fields).length) throw validation(fields);
  const row = await c.env.DB.prepare("SELECT expires_at, removed_at FROM credentials WHERE id = ?").bind(id).first<{ expires_at: string | null; removed_at: string | null }>();
  if (!row) throw new HttpError(404, "not_found", "Credential not found");
  if (row.removed_at) throw new HttpError(409, "removed", "This credential was removed, so it can't be muted.");
  await c.env.DB.prepare(
    `INSERT INTO mutes (credential_id, muted_by, muted_at, reason, note, until, expires_at_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (credential_id) DO UPDATE SET muted_by = excluded.muted_by, muted_at = excluded.muted_at, reason = excluded.reason,
       note = excluded.note, until = excluded.until, expires_at_snapshot = excluded.expires_at_snapshot`,
  )
    .bind(id, me.email, nowIso(), reason, note || null, until, row.expires_at)
    .run();
  await audit(c.env.DB, c.get("log"), { actor: me.email, action: "credential.mute", target: id, detail: { reason, note: note || null, until } });
  return c.json(await loadCredential(c, id));
});

credentialRoutes.delete("/:id/mute", async (c) => {
  const me = c.get("me");
  const id = c.req.param("id");
  await c.env.DB.prepare("DELETE FROM mutes WHERE credential_id = ?").bind(id).run();
  await audit(c.env.DB, c.get("log"), { actor: me.email, action: "credential.unmute", target: id });
  return c.json(await loadCredential(c, id));
});
