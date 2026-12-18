// Notification channels (spec 5.5, 5.9, 12). Webhook URL, auth header value, and signing secret are write-only:
// stored encrypted and never returned. Secret fields in input: omitted = keep, null = remove.
import { Hono } from "hono";
import type { Channel, ChannelInput } from "../../shared/api.ts";
import { sendTest, webhookTarget, webhookUrlProblem, type ChannelDbRow } from "../alerts/deliver.ts";
import { encryptSecret } from "../crypto.ts";
import { HttpError, audit, isRecord, limitTests, nowIso, parseJson, randomId, validation } from "../lib.ts";
import { readJson, type AppEnv } from "../http.ts";
import { seedDefaults } from "../seed.ts";

const MAX_CHANNELS = 20;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEADER_NAME = /^[A-Za-z0-9-]+$/;
const RESERVED_HEADERS = new Set(["content-type", "content-length", "host", "user-agent", "x-signature-256"]);

export function toChannel(row: ChannelDbRow): Channel {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    enabled: Boolean(row.enabled),
    ...(row.type === "email" ? { recipients: parseJson<string[]>(row.recipients, []) } : {}),
    ...(row.type === "webhook"
      ? {
          webhook: {
            urlDisplay: row.webhook_url_display ?? "",
            authHeaderName: row.auth_header_name,
            hasAuthHeader: Boolean(row.auth_header_value),
            hasSigningSecret: Boolean(row.signing_secret),
          },
        }
      : {}),
    lastDelivery: parseJson<Channel["lastDelivery"]>(row.last_delivery, null),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

const urlDisplay = (url: string) => {
  const u = new URL(url);
  return `${u.protocol}//${u.host}/…`;
};

interface Resolved {
  name: string;
  type: "email" | "webhook";
  enabled: boolean;
  recipients: string[];
  url: string | null | undefined; // undefined = keep
  authHeaderName: string | null;
  authHeaderValue: string | null | undefined;
  signingSecret: string | null | undefined;
}

type ChannelField = "name" | "type" | "enabled" | "recipients" | "url" | "authHeaderName" | "authHeaderValue" | "signingSecret";

/**
 * The channel fields in a request body, each checked for its type (parsed at the boundary), so a
 * malformed body is a 422 instead of a crash. Omitted fields stay omitted: an edit keeps what's stored.
 */
function parseChannelInput(body: Record<string, unknown>): Partial<ChannelInput> {
  const fields: Partial<Record<ChannelField, string>> = {};
  const input: Partial<ChannelInput> = {};
  const { name, type, enabled, recipients, webhook } = body;
  if (typeof name === "string") input.name = name;
  else if (name !== undefined) fields.name = "Enter a name.";
  if (type === "email" || type === "webhook") input.type = type;
  else if (type !== undefined) fields.type = "Choose Email or Webhook.";
  if (typeof enabled === "boolean") input.enabled = enabled;
  else if (enabled !== undefined) fields.enabled = "Turn the channel on or off.";
  if (Array.isArray(recipients) && recipients.every((r): r is string => typeof r === "string")) input.recipients = recipients;
  else if (recipients !== undefined) fields.recipients = "Add recipients as email addresses.";
  if (isRecord(webhook)) {
    const parsed: NonNullable<ChannelInput["webhook"]> = {};
    const { url, authHeaderName, authHeaderValue, signingSecret } = webhook;
    if (typeof url === "string") parsed.url = url;
    else if (url !== undefined) fields.url = "Enter a URL that starts with https://.";
    // Secret fields: omitted = keep, null = remove.
    const nullable = (key: "authHeaderName" | "authHeaderValue" | "signingSecret", value: unknown, message: string) => {
      if (value === null || typeof value === "string") parsed[key] = value;
      else if (value !== undefined) fields[key] = message;
    };
    nullable("authHeaderName", authHeaderName, "Header names can only use letters, numbers, and hyphens.");
    nullable("authHeaderValue", authHeaderValue, "Enter a header value, or clear the header name.");
    nullable("signingSecret", signingSecret, "Enter a signing secret, or remove it.");
    input.webhook = parsed;
  } else if (webhook !== undefined && webhook !== null) {
    fields.url = "Enter a URL that starts with https://.";
  }
  if (Object.keys(fields).length) throw validation(fields);
  return input;
}

/** Merges input over the stored channel and validates (spec 5.9.1 validation rules). */
function resolve(input: Partial<ChannelInput>, existing: ChannelDbRow | null): Resolved {
  const fields: Partial<Record<ChannelField, string>> = {};
  const type = existing?.type ?? input.type;
  if (type !== "email" && type !== "webhook") throw validation({ type: "Choose Email or Webhook." });
  const name = (input.name ?? existing?.name ?? "").trim();
  if (!name) fields.name = "Enter a name.";
  else if (name.length > 60) fields.name = "Keep the name under 60 characters.";
  const enabled = input.enabled ?? (existing ? Boolean(existing.enabled) : true);

  let recipients: string[] = [];
  if (type === "email") {
    recipients = [...new Set((input.recipients ?? parseJson<string[]>(existing?.recipients, [])).map((r) => r.trim()).filter(Boolean))];
    const bad = recipients.find((r) => !EMAIL.test(r));
    if (recipients.length === 0) fields.recipients = "Add at least 1 recipient.";
    else if (recipients.length > 20) fields.recipients = "Add up to 20 recipients.";
    else if (bad) fields.recipients = `${bad} isn't a valid email address.`;
  }

  const webhook = input.webhook ?? {};
  let url: string | null | undefined;
  let authHeaderName: string | null = existing?.auth_header_name ?? null;
  let authHeaderValue: string | null | undefined;
  let signingSecret: string | null | undefined;
  if (type === "webhook") {
    if (webhook.url !== undefined) {
      url = webhook.url;
      const problem = typeof webhook.url === "string" ? webhookUrlProblem(webhook.url) : "Enter a URL that starts with https://.";
      if (problem) fields.url = problem;
    } else if (!existing?.webhook_url) {
      fields.url = "Enter a URL that starts with https://.";
    }
    if (webhook.authHeaderName !== undefined) authHeaderName = webhook.authHeaderName?.trim() || null;
    if (authHeaderName && !HEADER_NAME.test(authHeaderName)) fields.authHeaderName = "Header names can only use letters, numbers, and hyphens.";
    else if (authHeaderName && RESERVED_HEADERS.has(authHeaderName.toLowerCase())) fields.authHeaderName = `${authHeaderName} is set by the monitor. Use another header.`;
    authHeaderValue = webhook.authHeaderValue;
    if (authHeaderName && (authHeaderValue === null || (authHeaderValue === undefined && !existing?.auth_header_value))) {
      fields.authHeaderValue = "Enter a header value, or clear the header name.";
    }
    if (!authHeaderName) authHeaderValue = null;
    signingSecret = webhook.signingSecret;

    // Stored secrets only go to the host they were entered for. Moving the URL to another host needs them again,
    // or an admin could send them to their own endpoint with Send test (spec 12: write-only secrets).
    if (existing && webhook.url !== undefined && !fields.url) {
      const oldHost = existing.webhook_url_display ? new URL(existing.webhook_url_display.replace("/…", "/")).host : null;
      if (oldHost && new URL(webhook.url).host !== oldHost) {
        if (existing.auth_header_value && authHeaderValue === undefined && authHeaderName) fields.authHeaderValue = "Enter the header value again for the new host.";
        if (existing.signing_secret && signingSecret === undefined) fields.signingSecret = "Enter the signing secret again for the new host.";
        if (Object.keys(fields).length) throw validation(fields, "The URL's host changed, so enter the header value and signing secret again.");
      }
    }
  }
  if (Object.keys(fields).length) throw validation(fields);
  return { name, type, enabled, recipients, url, authHeaderName, authHeaderValue, signingSecret };
}

async function secretColumn(env: Env, value: string | null | undefined, current: string | null): Promise<string | null> {
  if (value === undefined) return current;
  if (value === null || value === "") return null;
  return encryptSecret(env, value);
}

async function getChannel(db: D1Database, id: string): Promise<ChannelDbRow> {
  const row = await db.prepare("SELECT * FROM channels WHERE id = ? AND deleted_at IS NULL").bind(id).first<ChannelDbRow>();
  if (!row) throw new HttpError(404, "not_found", "Channel not found");
  return row;
}

/** What gets logged: never secret values. */
const auditDetail = (r: Resolved) => ({
  name: r.name,
  type: r.type,
  enabled: r.enabled,
  recipients: r.type === "email" ? r.recipients : undefined,
  url: r.url === undefined ? undefined : r.url ? urlDisplay(r.url) : null,
  authHeaderName: r.authHeaderName,
  authHeaderValue: r.authHeaderValue === undefined ? undefined : r.authHeaderValue ? "set" : "removed",
  signingSecret: r.signingSecret === undefined ? undefined : r.signingSecret ? "set" : "removed",
});

export const channelRoutes = new Hono<AppEnv>();

channelRoutes.get("/", async (c) => {
  await seedDefaults(c.env.DB, c.env);
  const rows = (await c.env.DB.prepare("SELECT * FROM channels WHERE deleted_at IS NULL ORDER BY created_at").all<ChannelDbRow>()).results;
  return c.json(rows.map(toChannel));
});

channelRoutes.post("/", async (c) => {
  const me = c.get("me");
  const db = c.env.DB;
  const count = await db.prepare("SELECT COUNT(*) AS n FROM channels WHERE deleted_at IS NULL").first<number>("n");
  if ((count ?? 0) >= MAX_CHANNELS) throw new HttpError(422, "validation", "You've reached the limit of 20 channels. Delete one to add another.");
  const r = resolve(parseChannelInput(await readJson(c)), null);
  const id = randomId("chn", 10);
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO channels (id, name, type, enabled, recipients, webhook_url, webhook_url_display, auth_header_name, auth_header_value, signing_secret, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      r.name,
      r.type,
      r.enabled ? 1 : 0,
      r.type === "email" ? JSON.stringify(r.recipients) : null,
      r.url ? await encryptSecret(c.env, r.url) : null,
      r.url ? urlDisplay(r.url) : null,
      r.authHeaderName,
      await secretColumn(c.env, r.authHeaderValue, null),
      await secretColumn(c.env, r.signingSecret, null),
      now,
      me.email,
      now,
    )
    .run();
  await audit(db, c.get("log"), { actor: me.email, action: "channel.create", target: id, detail: auditDetail(r) });
  return c.json(toChannel(await getChannel(db, id)));
});

// Declared before "/:id" so "test" isn't read as a channel ID.
channelRoutes.post("/test", async (c) => {
  const me = c.get("me");
  await limitTests(c.env.DB, me.email, c.get("log"));
  const body = await readJson(c);
  const rawId = body["id"];
  if (rawId !== undefined && rawId !== null && typeof rawId !== "string") throw new HttpError(400, "bad_request", "The channel ID must be a string.");
  const id = rawId || null;
  const existing = id ? await getChannel(c.env.DB, id) : null;
  const r = resolve(parseChannelInput(body), existing);
  const stored = existing ? await webhookTarget(c.env, existing) : null;
  const result = await sendTest(c.env, {
    type: r.type,
    recipients: r.recipients,
    webhook:
      r.type === "webhook"
        ? {
            url: r.url ?? stored?.url ?? "",
            authHeaderName: r.authHeaderName,
            authHeaderValue: r.authHeaderValue === undefined ? (stored?.authHeaderValue ?? null) : r.authHeaderValue,
            signingSecret: r.signingSecret === undefined ? (stored?.signingSecret ?? null) : r.signingSecret,
          }
        : null,
  });
  await audit(c.env.DB, c.get("log"), { actor: me.email, action: "channel.test", target: id, detail: { ok: result.ok, message: result.message, draft: true } });
  return c.json(result);
});

channelRoutes.post("/:id/test", async (c) => {
  const me = c.get("me");
  await limitTests(c.env.DB, me.email, c.get("log"));
  const row = await getChannel(c.env.DB, c.req.param("id"));
  const result = await sendTest(c.env, {
    type: row.type,
    recipients: parseJson<string[]>(row.recipients, []),
    webhook: row.type === "webhook" ? await webhookTarget(c.env, row) : null,
  });
  await c.env.DB.prepare("UPDATE channels SET last_delivery = ? WHERE id = ?")
    .bind(JSON.stringify({ status: result.ok ? "sent" : "failed", at: result.at, error: result.ok ? null : result.message, test: true }), row.id)
    .run();
  await audit(c.env.DB, c.get("log"), { actor: me.email, action: "channel.test", target: row.id, detail: { ok: result.ok, message: result.message } });
  return c.json(result);
});

channelRoutes.patch("/:id", async (c) => {
  const me = c.get("me");
  const db = c.env.DB;
  const existing = await getChannel(db, c.req.param("id"));
  const r = resolve(parseChannelInput(await readJson(c)), existing);
  await db
    .prepare(
      `UPDATE channels SET name = ?, enabled = ?, recipients = ?, webhook_url = ?, webhook_url_display = ?, auth_header_name = ?,
         auth_header_value = ?, signing_secret = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      r.name,
      r.enabled ? 1 : 0,
      r.type === "email" ? JSON.stringify(r.recipients) : null,
      r.url === undefined ? existing.webhook_url : r.url ? await encryptSecret(c.env, r.url) : null,
      r.url === undefined ? existing.webhook_url_display : r.url ? urlDisplay(r.url) : null,
      r.authHeaderName,
      await secretColumn(c.env, r.authHeaderValue, existing.auth_header_value),
      await secretColumn(c.env, r.signingSecret, existing.signing_secret),
      me.email,
      nowIso(),
      existing.id,
    )
    .run();
  await audit(db, c.get("log"), { actor: me.email, action: "channel.update", target: existing.id, detail: auditDetail(r) });
  return c.json(toChannel(await getChannel(db, existing.id)));
});

channelRoutes.delete("/:id", async (c) => {
  const me = c.get("me");
  const db = c.env.DB;
  const existing = await getChannel(db, c.req.param("id"));
  // Soft delete: delivery history keeps pointing at it, shown as "(deleted)".
  await db
    .prepare("UPDATE channels SET deleted_at = ?, enabled = 0, webhook_url = NULL, auth_header_value = NULL, signing_secret = NULL WHERE id = ?")
    .bind(nowIso(), existing.id)
    .run();
  await audit(db, c.get("log"), { actor: me.email, action: "channel.delete", target: existing.id, detail: { name: existing.name } });
  return c.body(null, 204);
});
