// Alert thresholds, the source-failure switch (spec 5.5), and how email is sent (decision 58).
import { Hono } from "hono";
import type { EmailDeliveryInput, Settings } from "../../shared/api.ts";
import { THRESHOLD_GROUPS, THRESHOLD_OPTIONS, type Thresholds } from "../../shared/credentials.ts";
import { testEmail } from "../alerts/deliver.ts";
import { assertSecretKey, encryptSecret } from "../crypto.ts";
import {
  EMAIL_DELIVERY_KEY,
  clientSecretContext,
  currentMailer,
  describeEmailDelivery,
  emailBinding,
  isGraphCloud,
  loadEmailDelivery,
  mailerFor,
  microsoftUnavailable,
  readClientSecret,
  verifyGraphCredentials,
  type GraphField,
  type Mailer,
  type StoredEmailDelivery,
} from "../email.ts";
import { readJson, type AppEnv, type Ctx } from "../http.ts";
import { HttpError, audit, auditStatement, batchResults, isRecord, limitTests, loadSettings, logAudit, nowIso, secretValue, validation } from "../lib.ts";

const UPSERT = `INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`;

async function settingsResponse(c: Ctx): Promise<Settings> {
  const s = await loadSettings(c.env.DB);
  // Thresholds still load if the email setting can't be read.
  const alertFrom = await describeEmailDelivery(c.env).then(
    (email) => email.from,
    (error: unknown) => {
      c.get("log").error("email_delivery_unreadable", error);
      return null;
    },
  );
  return { thresholds: s.thresholds, sourceFailureAlerts: s.sourceFailureAlerts, alertFrom, updatedBy: s.updatedBy, updatedAt: s.updatedAt };
}

export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.get("/", async (c) => c.json(await settingsResponse(c)));

settingsRoutes.put("/", async (c) => {
  const me = c.get("me");
  const body = await readJson(c);
  const sent = isRecord(body["thresholds"]) ? body["thresholds"] : {};
  const sourceFailureAlerts = body["sourceFailureAlerts"];
  const allowed = new Set<number>(THRESHOLD_OPTIONS);
  const fields: Partial<Record<keyof Thresholds | "sourceFailureAlerts", string>> = {};
  const clean = (key: keyof Thresholds): number[] => {
    const value = sent[key];
    if (!Array.isArray(value) || !value.every((v): v is number => typeof v === "number" && allowed.has(v))) {
      fields[key] = "Choose from 90, 60, 30, 14, 7, 3, and 1 days.";
      return [];
    }
    return [...new Set(value)].sort((a, b) => b - a);
  };
  // A group the client didn't send (an older dashboard) keeps its stored value (decision 46).
  const stored = (await loadSettings(c.env.DB)).thresholds;
  const thresholds: Thresholds = { ...stored };
  for (const g of THRESHOLD_GROUPS) {
    if (sent[g.key] !== undefined) thresholds[g.key] = clean(g.key);
    // Edge certificates always alert at 1 day, so an empty list is fine there.
    if (g.key !== "certificates" && !fields[g.key] && thresholds[g.key].length === 0) fields[g.key] = "Select at least 1 threshold.";
  }
  if (typeof sourceFailureAlerts !== "boolean") fields.sourceFailureAlerts = "Turn source alerts on or off.";
  if (typeof sourceFailureAlerts !== "boolean" || Object.keys(fields).length) throw validation(fields);
  thresholds.certificates = [...new Set([...thresholds.certificates, 1])].sort((a, b) => b - a);
  const now = nowIso();
  const entry = { actor: me.email, action: "settings.update", target: null, detail: { thresholds, sourceFailureAlerts } };
  await batchResults(c.env.DB, [
    c.env.DB.prepare(UPSERT).bind("thresholds", JSON.stringify(thresholds), me.email, now),
    c.env.DB.prepare(UPSERT).bind("sourceFailureAlerts", JSON.stringify(sourceFailureAlerts), me.email, now),
    auditStatement(c.env.DB, entry, now),
  ] as const);
  logAudit(c.get("log"), entry);
  return c.json(await settingsResponse(c));
});

// ---------------------------------------------------------------- email delivery (decision 58)

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_DOMAIN = /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i;
/**
 * A deliberately plain address: it goes into the Graph URL path and into the PowerShell commands the dialog shows, so
 * no `/`, `%`, `?`, quotes, or `$`.
 */
const SENDER = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date (2026-02-31 fails), as YYYY-MM-DD. */
const validDate = (value: string) => DATE.test(value) && !Number.isNaN(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

interface Resolved {
  delivery: StoredEmailDelivery;
  /** A newly entered client secret, in plain text, for checking and encrypting. */
  newSecret: string | undefined;
}

/** Validates input against the stored setting. The stored client secret is only reused for the same tenant, app, and cloud. */
async function resolveDelivery(env: Env, raw: unknown): Promise<Resolved> {
  const input = isRecord(raw) ? raw : {};
  const provider: unknown = input["provider"];
  const stored = await loadEmailDelivery(env);
  if (provider === "cloudflare") {
    if (!emailBinding(env)) {
      throw validation({ provider: "This Worker has no Email Service binding (EMAIL), so it can only send through Microsoft 365." });
    }
    if (!secretValue(env, "ALERT_FROM")) {
      throw validation({ provider: "ALERT_FROM isn't set, so Cloudflare Email Service has no sender. Set email.from in deployment.json and deploy, or keep Microsoft 365." });
    }
    // The Microsoft 365 setup stays, so switching back needs nothing re-entered.
    return { delivery: { provider: "cloudflare", microsoft365: stored.microsoft365 }, newSecret: undefined };
  }
  if (provider !== "microsoft365") throw validation({ provider: "Choose Cloudflare Email Service or Microsoft 365." });
  // The client secret is encrypted with CHANNEL_SECRET_KEY: stop before anything goes to Microsoft if it's missing.
  await assertSecretKey(env);

  const m = isRecord(input["microsoft365"]) ? input["microsoft365"] : {};
  const str = (key: keyof NonNullable<EmailDeliveryInput["microsoft365"]>) => {
    const value = m[key];
    return typeof value === "string" ? value.trim() : "";
  };
  const fields: Partial<Record<GraphField | "secretExpiresAt", string>> = {};
  const cloud = str("cloud");
  const tenantId = str("tenantId").toLowerCase();
  const clientId = str("clientId").toLowerCase();
  const sender = str("sender").toLowerCase();
  const newSecret = str("clientSecret") || undefined;
  const expires = m["secretExpiresAt"] === null || m["secretExpiresAt"] === undefined ? null : str("secretExpiresAt") || null;
  if (!isGraphCloud(cloud)) fields.cloud = "Choose Global or GCC, GCC High, or DoD.";
  if (!GUID.test(tenantId) && !TENANT_DOMAIN.test(tenantId)) {
    fields.tenantId = "Enter the Directory (tenant) ID: a GUID like 00000000-0000-0000-0000-000000000000, or a domain like agency.onmicrosoft.com.";
  }
  if (!GUID.test(clientId)) fields.clientId = "Enter the Application (client) ID, a GUID like 00000000-0000-0000-0000-000000000000.";
  if (sender.length > 254 || !SENDER.test(sender)) {
    fields.sender = "Enter the mailbox address emails come from, for example credential-alerts@agency.gov, using only letters, numbers, and . _ + - before the @.";
  }
  if (expires !== null && !validDate(expires)) fields.secretExpiresAt = "Enter a date.";
  // A static secret needs a rotation schedule. Entra shows each secret's expiry, so a new one comes with it.
  else if (newSecret !== undefined && expires === null) fields.secretExpiresAt = "Enter when this secret expires. Certificates & secrets in Entra shows it.";
  else if (newSecret !== undefined && expires !== null && expires < nowIso().slice(0, 10)) fields.secretExpiresAt = "That date has passed, so this secret has expired. Create a new one in Entra.";
  if (newSecret !== undefined && (newSecret.length < 8 || newSecret.length > 512 || /\s/.test(newSecret))) fields.clientSecret = "Paste the client secret's Value, with no spaces.";
  const previous = stored.microsoft365;
  const sameApp = Boolean(previous && previous.cloud === cloud && previous.tenantId === tenantId && previous.clientId === clientId);
  if (newSecret === undefined && !fields.clientSecret) {
    if (!previous?.clientSecret) fields.clientSecret = "Paste the client secret's Value.";
    // Like webhook secrets (spec 12), a stored secret only goes to the app it was entered for.
    else if (!sameApp) fields.clientSecret = "Enter the client secret again: the tenant, app, or cloud changed.";
  }
  if (!isGraphCloud(cloud) || Object.keys(fields).length) throw validation(fields);
  // Only the same app's stored secret carries over; a new secret is encrypted when it's saved.
  const kept = newSecret === undefined && sameApp && previous ? previous.clientSecret : "";
  return {
    delivery: {
      provider: "microsoft365",
      microsoft365: { cloud, tenantId, clientId, sender, clientSecret: kept, secretExpiresAt: expires },
    },
    newSecret,
  };
}

/** The client secret to use: the newly entered one, or the stored one. Never logged. */
async function plainSecret(c: Ctx, resolved: Resolved): Promise<string> {
  if (resolved.newSecret) return resolved.newSecret;
  const m = resolved.delivery.microsoft365;
  const read = m ? await readClientSecret(c.env, m) : null;
  if (read?.ok) return read.secret;
  c.get("log").warn("email_secret_unreadable", { key_problem: read?.keyProblem ?? false });
  if (read?.keyProblem) throw new HttpError(500, "invalid_key", read.message);
  throw validation({ clientSecret: "The stored client secret can't be read. Paste it again." });
}

/** Microsoft's answer as an API error: under the field it points at, as a banner, or 502 when Microsoft is down. */
function graphError(failure: { message: string; httpStatus: number | null; field?: GraphField }): HttpError {
  if (microsoftUnavailable(failure)) return new HttpError(502, "microsoft_unavailable", `${failure.message}. Try again in a minute.`);
  // Problems tied to a field show under it; others (for example Conditional Access) show as a banner.
  if (failure.field) return validation({ [failure.field]: failure.message }, failure.message);
  return new HttpError(422, "microsoft_signin_failed", failure.message);
}

settingsRoutes.get("/email", async (c) => c.json(await describeEmailDelivery(c.env)));

/**
 * Deletes the Microsoft 365 settings and the stored client secret (secrets are removed when they're no
 * longer used). Email moves to Cloudflare when it can send; otherwise it's Microsoft 365, not set up, and stops.
 */
settingsRoutes.delete("/email/microsoft365", async (c) => {
  const me = c.get("me");
  const stored = await loadEmailDelivery(c.env);
  const m = stored.microsoft365;
  if (!m) throw new HttpError(404, "not_found", "There are no Microsoft 365 settings to remove.");
  const cloudflareUsable = Boolean(emailBinding(c.env) && secretValue(c.env, "ALERT_FROM"));
  const delivery: StoredEmailDelivery = { provider: stored.provider === "cloudflare" || cloudflareUsable ? "cloudflare" : "microsoft365", microsoft365: null };
  const now = nowIso();
  const entry = {
    actor: me.email,
    action: "settings.email.remove_microsoft365",
    target: null,
    detail: { previousProvider: stored.provider, provider: delivery.provider, cloud: m.cloud, tenantId: m.tenantId, clientId: m.clientId, sender: m.sender },
  };
  await batchResults(c.env.DB, [c.env.DB.prepare(UPSERT).bind(EMAIL_DELIVERY_KEY, JSON.stringify(delivery), me.email, now), auditStatement(c.env.DB, entry, now)] as const);
  logAudit(c.get("log"), entry);
  c.get("log").info("email_microsoft365_removed", { provider: delivery.provider });
  return c.json(await describeEmailDelivery(c.env));
});

settingsRoutes.put("/email", async (c) => {
  const me = c.get("me");
  const resolved = await resolveDelivery(c.env, await readJson(c));
  const m = resolved.delivery.microsoft365;
  if (resolved.delivery.provider === "microsoft365" && m) {
    // Saving checks the tenant, app, and secret with Microsoft; sending rights show up in Send test.
    const failure = await verifyGraphCredentials(m, await plainSecret(c, resolved));
    if (failure) throw graphError(failure);
    if (resolved.newSecret) m.clientSecret = await encryptSecret(c.env, resolved.newSecret, clientSecretContext(m));
  }
  const now = nowIso();
  const entry = {
    actor: me.email,
    action: "settings.email.update",
    target: null,
    detail: {
      provider: resolved.delivery.provider,
      ...(m ? { cloud: m.cloud, tenantId: m.tenantId, clientId: m.clientId, sender: m.sender, secretExpiresAt: m.secretExpiresAt } : {}),
      clientSecret: resolved.newSecret ? "replaced" : "kept",
    },
  };
  await batchResults(c.env.DB, [
    c.env.DB.prepare(UPSERT).bind(EMAIL_DELIVERY_KEY, JSON.stringify(resolved.delivery), me.email, now),
    auditStatement(c.env.DB, entry, now),
  ] as const);
  logAudit(c.get("log"), entry);
  c.get("log").info("email_delivery_updated", { provider: resolved.delivery.provider });
  return c.json(await describeEmailDelivery(c.env));
});

/** Sends a test email to the signed-in admin with the saved setting, or with an unsaved draft from the dialog. */
settingsRoutes.post("/email/test", async (c) => {
  const me = c.get("me");
  await limitTests(c.env.DB, me.email, c.get("log"));
  const body = await readJson(c);
  // Always the signed-in admin: a test can't be used to mail anyone else.
  const to = me.email.toLowerCase();
  let mailer: Mailer;
  /** For the audit row: which unsaved setting was tried. */
  let draft: Record<string, string> | null = null;
  if (body["draft"] !== undefined) {
    const resolved = await resolveDelivery(c.env, body["draft"]);
    const m = resolved.delivery.microsoft365;
    const secret = resolved.delivery.provider === "microsoft365" ? await plainSecret(c, resolved) : undefined;
    mailer = await mailerFor(c.env, resolved.delivery, secret);
    draft =
      resolved.delivery.provider === "microsoft365" && m
        ? { cloud: m.cloud, tenantId: m.tenantId, clientId: m.clientId, sender: m.sender, clientSecret: resolved.newSecret ? "new" : "stored" }
        : {};
  } else {
    mailer = await currentMailer(c.env);
  }
  const mail = testEmail(c.env, mailer.provider);
  const result = await mailer.send([to], mail.subject, mail.text, mail.html);
  await audit(c.env.DB, c.get("log"), {
    actor: me.email,
    action: "settings.email.test",
    target: null,
    detail: { ok: result.ok, message: result.message, provider: mailer.provider, draft: draft !== null, ...draft },
  });
  if (!result.ok) c.get("log").warn("email_send_failed", { provider: mailer.provider, http_status: result.httpStatus, test: true });
  // An unsaved setting that Microsoft rejects shows under the field to fix, as on Save. Sending rights (the sender)
  // and outages stay in the test result.
  if (draft !== null && !result.ok && result.field && result.field !== "sender" && !microsoftUnavailable(result)) {
    throw validation({ [result.field]: result.message }, result.message);
  }
  return c.json({ ok: result.ok, message: result.message, httpStatus: result.httpStatus, at: nowIso() });
});
