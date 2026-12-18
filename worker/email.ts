// How email channels send (decision 58): Cloudflare Email Service (the EMAIL send_email binding and ALERT_FROM), or a
// mailbox in the organization's Microsoft 365 tenant through Microsoft Graph. Admins choose on the Notifications page;
// the choice is the `emailDelivery` settings row, with the Microsoft 365 client secret encrypted (v2, bound to the row
// and to the app it was entered for).
import type { EmailDelivery, GraphCloud } from "../shared/api.ts";
import { decryptSecret } from "./crypto.ts";
import { HttpError, isRecord, parseJson, secretValue } from "./lib.ts";

export const EMAIL_DELIVERY_KEY = "emailDelivery";
const CLIENT_SECRET_CONTEXT = "settings.emailDelivery.clientSecret";

const GRAPH_HOSTS: Record<GraphCloud, { login: string; graph: string }> = {
  global: { login: "https://login.microsoftonline.com", graph: "https://graph.microsoft.com" },
  usgov: { login: "https://login.microsoftonline.us", graph: "https://graph.microsoft.us" },
  dod: { login: "https://login.microsoftonline.us", graph: "https://dod-graph.microsoft.us" },
};

export function isGraphCloud(value: unknown): value is GraphCloud {
  return typeof value === "string" && Object.hasOwn(GRAPH_HOSTS, value);
}

export interface StoredMicrosoft365 {
  cloud: GraphCloud;
  tenantId: string;
  clientId: string;
  sender: string;
  /** AES-GCM v2 ciphertext (worker/crypto.ts), or "" when none is stored. */
  clientSecret: string;
  secretExpiresAt: string | null;
}

export interface StoredEmailDelivery {
  provider: "cloudflare" | "microsoft365";
  microsoft365: StoredMicrosoft365 | null;
}

export type GraphField = "cloud" | "tenantId" | "clientId" | "clientSecret" | "sender";

export interface SendResult {
  ok: boolean;
  message: string;
  httpStatus: number | null;
  /** Microsoft 365: the setting to fix, when Microsoft's answer points at one. */
  field?: GraphField;
}

/**
 * The encryption context (additional data) for the client secret. It names the app, so a secret only decrypts for
 * the cloud, tenant, and client it was entered for, even if the row is edited in D1.
 */
export function clientSecretContext(m: Pick<StoredMicrosoft365, "cloud" | "tenantId" | "clientId">): string {
  return `${CLIENT_SECRET_CONTEXT}:${m.cloud}:${m.tenantId}:${m.clientId}`;
}

/** The Email Service binding, if this deployment has one. It's optional (decision 58), so it's looked up by name. */
export function emailBinding(env: Env): SendEmail | null {
  const value: unknown = Reflect.get(env, "EMAIL");
  return value && typeof value === "object" && "send" in value && typeof value.send === "function" ? (value as SendEmail) : null;
}

/** The stored row, checked field by field: anything that isn't a usable setting is treated as not set. */
function parseStored(value: string | undefined): Partial<StoredEmailDelivery> {
  const r = parseJson<unknown>(value, null);
  if (!isRecord(r)) return {};
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const provider = r["provider"] === "cloudflare" || r["provider"] === "microsoft365" ? r["provider"] : undefined;
  const m = isRecord(r["microsoft365"]) ? r["microsoft365"] : null;
  const cloud = m?.["cloud"];
  const tenantId = str(m?.["tenantId"]);
  const clientId = str(m?.["clientId"]);
  const sender = str(m?.["sender"]);
  const microsoft365 =
    m && isGraphCloud(cloud) && tenantId && clientId && sender
      ? { cloud, tenantId, clientId, sender, clientSecret: str(m["clientSecret"]) ?? "", secretExpiresAt: str(m["secretExpiresAt"]) }
      : null;
  return { ...(provider ? { provider } : {}), microsoft365 };
}

export async function loadEmailDelivery(env: Env): Promise<StoredEmailDelivery & { updatedBy: string | null; updatedAt: string | null }> {
  const row = await env.DB.prepare("SELECT value, updated_by, updated_at FROM settings WHERE key = ?")
    .bind(EMAIL_DELIVERY_KEY)
    .first<{ value: string; updated_by: string | null; updated_at: string | null }>();
  const stored = parseStored(row?.value);
  // Before anyone chooses: Cloudflare when the binding exists, otherwise Microsoft 365 (not set up yet).
  const provider = stored.provider ?? (emailBinding(env) ? "cloudflare" : "microsoft365");
  return { provider, microsoft365: stored.microsoft365 ?? null, updatedBy: row?.updated_by ?? null, updatedAt: row?.updated_at ?? null };
}

/** The API view: everything but the secret. */
export async function describeEmailDelivery(env: Env): Promise<EmailDelivery> {
  const stored = await loadEmailDelivery(env);
  const cloudflareAvailable = Boolean(emailBinding(env));
  const cloudflareFrom = secretValue(env, "ALERT_FROM") ?? null;
  const m = stored.microsoft365;
  return {
    provider: stored.provider,
    cloudflareAvailable,
    cloudflareFrom,
    microsoft365: m
      ? { cloud: m.cloud, tenantId: m.tenantId, clientId: m.clientId, sender: m.sender, hasClientSecret: Boolean(m.clientSecret), secretExpiresAt: m.secretExpiresAt }
      : null,
    from: stored.provider === "microsoft365" ? (m?.sender ?? null) : cloudflareAvailable ? cloudflareFrom : null,
    updatedBy: stored.updatedBy,
    updatedAt: stored.updatedAt,
  };
}

// ---------------------------------------------------------------- Microsoft Graph

const CALL_TIMEOUT_MS = 10_000;
/**
 * One send (token, sendMail, and the 401 retry) gets 20 s in all, so a digest run never goes past the scan's 30 s
 * heartbeat on one channel (HEARTBEAT_STALE_MS).
 */
const SEND_BUDGET_MS = 20_000;

export interface GraphConfig {
  cloud: GraphCloud;
  tenantId: string;
  clientId: string;
  sender: string;
}

export interface GraphFailure {
  ok: false;
  message: string;
  httpStatus: number | null;
  field?: GraphField;
}

// One cached token per app and secret; Microsoft's tokens last about an hour.
let tokenCache: { key: string; token: string; expiresAt: number } | null = null;

async function cacheKey(cfg: GraphConfig, secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  return `${cfg.cloud}|${cfg.tenantId}|${cfg.clientId}|${Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** A fetch to a fixed Microsoft host: no redirects (they'd resend the body), and a timeout within the deadline. */
async function microsoftFetch(url: string, init: RequestInit, deadline: number, what: string): Promise<Response | GraphFailure> {
  const left = deadline - Date.now();
  if (left < 1000) return { ok: false, httpStatus: null, message: `${what} didn't answer in time` };
  try {
    const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left)) });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return { ok: false, httpStatus: response.status, message: `${what} returned an unexpected redirect` };
    }
    return response;
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, httpStatus: null, message: timedOut ? `${what} timed out` : `Couldn't reach ${what}` };
  }
}

/** Microsoft identity platform errors (AADSTS codes) as messages that say which field to fix. */
function tokenFailure(status: number, body: unknown): GraphFailure {
  const { error, error_description: errorDescription, error_codes: errorCodes } = isRecord(body) ? body : {};
  const codes = Array.isArray(errorCodes) ? errorCodes.map(Number) : [];
  const has = (...c: number[]) => c.some((x) => codes.includes(x));
  if (has(90002, 900023, 90013)) return { ok: false, httpStatus: status, field: "tenantId", message: "Microsoft can't find this tenant. Check the Directory (tenant) ID and the cloud." };
  if (has(700016)) return { ok: false, httpStatus: status, field: "clientId", message: "This app isn't registered in the tenant. Check the Application (client) ID." };
  if (has(7000222)) return { ok: false, httpStatus: status, field: "clientSecret", message: "The client secret has expired. Create a new one and paste its value." };
  if (has(7000215)) return { ok: false, httpStatus: status, field: "clientSecret", message: "Microsoft rejected the client secret. Paste the secret's Value, not its Secret ID." };
  if (has(500011)) {
    // Usually GCC High and DoD mixed up: they share a sign-in host but have different Graph hosts.
    return { ok: false, httpStatus: status, field: "cloud", message: "Microsoft Graph for this cloud isn't available in the tenant. Check the Microsoft 365 cloud (GCC High or DoD)." };
  }
  if (has(53003)) {
    return {
      ok: false,
      httpStatus: status,
      message:
        "A Conditional Access policy in your tenant blocked the app's sign-in (AADSTS53003). Ask your Entra admin to allow this app's workload identity to sign in from Cloudflare's network, or exclude it from the policy.",
    };
  }
  // Microsoft appends trace and correlation IDs; they don't help the admin here.
  const description = typeof errorDescription === "string" ? (errorDescription.split(/\r?\n/)[0] ?? "").replace(/\s*Trace ID:.*$/, "") : "";
  return { ok: false, httpStatus: status, message: `Microsoft sign-in failed: ${description || (typeof error === "string" ? error : `HTTP ${status}`)}`.slice(0, 240) };
}

async function graphToken(cfg: GraphConfig, secret: string, deadline: number, fresh = false): Promise<{ ok: true; token: string } | GraphFailure> {
  const key = await cacheKey(cfg, secret);
  if (!fresh && tokenCache?.key === key && tokenCache.expiresAt > Date.now()) return { ok: true, token: tokenCache.token };
  const hosts = GRAPH_HOSTS[cfg.cloud];
  const response = await microsoftFetch(
    `${hosts.login}/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: secret, scope: `${hosts.graph}/.default`, grant_type: "client_credentials" }),
    },
    deadline,
    "Microsoft sign-in",
  );
  if (!(response instanceof Response)) return response;
  const body = await readJsonBody(response);
  const token = body && typeof body === "object" && "access_token" in body && typeof body.access_token === "string" ? body.access_token : null;
  if (!response.ok || !token) return tokenFailure(response.status, body);
  const expiresIn = body && typeof body === "object" && "expires_in" in body ? Number(body.expires_in) : 3600;
  tokenCache = { key, token, expiresAt: Date.now() + Math.max(60, (Number.isFinite(expiresIn) ? expiresIn : 3600) - 300) * 1000 };
  return { ok: true, token };
}

/** Checks the tenant, app, and secret by getting a token. Sending rights are only known when a test is sent. */
export async function verifyGraphCredentials(cfg: GraphConfig, secret: string): Promise<GraphFailure | null> {
  const result = await graphToken(cfg, secret, Date.now() + SEND_BUDGET_MS, true);
  return result.ok ? null : result;
}

/** Microsoft being down or rate-limiting, as opposed to a setting being wrong. */
export function microsoftUnavailable(failure: Pick<GraphFailure, "httpStatus">): boolean {
  return failure.httpStatus === null || failure.httpStatus === 429 || failure.httpStatus >= 500;
}

function sendFailure(cfg: GraphConfig, status: number, body: unknown): GraphFailure {
  const error = isRecord(body) && isRecord(body["error"]) ? body["error"] : {};
  const code = typeof error["code"] === "string" ? error["code"] : `HTTP ${status}`;
  if (status === 403 || code === "ErrorAccessDenied") {
    return {
      ok: false,
      httpStatus: status,
      field: "sender",
      message: `Microsoft 365 didn't let the app send as ${cfg.sender} (${code}). Assign it Application Mail.Send for this mailbox in Exchange Online; a new assignment can take up to 2 hours.`,
    };
  }
  if (status === 404 || code === "ErrorInvalidUser" || code === "MailboxNotEnabledForRESTAPI") {
    return { ok: false, httpStatus: status, field: "sender", message: `${cfg.sender} isn't a mailbox in this Microsoft 365 tenant (${code}).` };
  }
  const message = typeof error["message"] === "string" ? error["message"] : "";
  return { ok: false, httpStatus: status, message: `Microsoft Graph: ${code}${message ? `: ${message}` : ""}`.slice(0, 240) };
}

/** POST /users/{sender}/sendMail. Graph takes one body, so the HTML version is sent. */
export async function graphSendMail(
  cfg: GraphConfig,
  secret: string,
  mail: { to: string[]; subject: string; html: string },
): Promise<{ ok: true } | GraphFailure> {
  const deadline = Date.now() + SEND_BUDGET_MS;
  for (let attempt = 0; ; attempt++) {
    const token = await graphToken(cfg, secret, deadline, attempt > 0);
    if (!token.ok) return token;
    const response = await microsoftFetch(
      `${GRAPH_HOSTS[cfg.cloud].graph}/v1.0/users/${encodeURIComponent(cfg.sender)}/sendMail`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            subject: mail.subject,
            body: { contentType: "HTML", content: mail.html },
            toRecipients: mail.to.map((address) => ({ emailAddress: { address } })),
          },
          saveToSentItems: false,
        }),
      },
      deadline,
      "Microsoft Graph",
    );
    if (!(response instanceof Response)) return response;
    // Graph answers 202 Accepted.
    if (response.ok) {
      await response.body?.cancel();
      return { ok: true };
    }
    const body = await readJsonBody(response);
    // A revoked or stale cached token: get a new one and try once more.
    if (response.status === 401 && attempt === 0) continue;
    return sendFailure(cfg, response.status, body);
  }
}

// ---------------------------------------------------------------- the sender digests and tests use

export interface Mailer {
  provider: "cloudflare" | "microsoft365";
  from: string | null;
  send(to: string[], subject: string, text: string, html: string): Promise<SendResult>;
}

const sentTo = (to: string[]) => `Sent to ${to.length} ${to.length === 1 ? "recipient" : "recipients"}`;

/** The stored client secret in plain text, or why it can't be read. Never logged. */
export async function readClientSecret(env: Env, m: StoredMicrosoft365): Promise<{ ok: true; secret: string } | { ok: false; message: string; keyProblem: boolean }> {
  try {
    const secret = await decryptSecret(env, m.clientSecret || null, clientSecretContext(m));
    if (secret) return { ok: true, secret };
  } catch (error) {
    // A missing or malformed CHANNEL_SECRET_KEY is a deployment problem, not a wrong secret.
    if (error instanceof HttpError) return { ok: false, keyProblem: true, message: `${error.message} The Microsoft 365 client secret can't be read.` };
  }
  return { ok: false, keyProblem: false, message: "The Microsoft 365 client secret can't be read. An admin has to enter it again on Notifications." };
}

/** A mailer for a delivery setting: the stored one, or an unsaved draft (Send test in the dialog). */
export async function mailerFor(env: Env, delivery: StoredEmailDelivery, plainSecret?: string): Promise<Mailer> {
  if (delivery.provider === "microsoft365") {
    const m = delivery.microsoft365;
    if (!m) return { provider: "microsoft365", from: null, send: async () => ({ ok: false, message: "Microsoft 365 isn't set up. An admin can set it up on Notifications.", httpStatus: null }) };
    return {
      provider: "microsoft365",
      from: m.sender,
      send: async (to, subject, _text, html) => {
        let secret = plainSecret;
        if (secret === undefined) {
          const read = await readClientSecret(env, m);
          if (!read.ok) return { ok: false, message: read.message, httpStatus: null };
          secret = read.secret;
        }
        const result = await graphSendMail(m, secret, { to, subject, html });
        if (result.ok) return { ok: true, message: sentTo(to), httpStatus: null };
        return { ok: false, message: result.message, httpStatus: result.httpStatus, ...(result.field ? { field: result.field } : {}) };
      },
    };
  }
  const binding = emailBinding(env);
  const from = secretValue(env, "ALERT_FROM") ?? null;
  return {
    provider: "cloudflare",
    from: binding ? from : null,
    send: async (to, subject, text, html) => {
      if (!binding) return { ok: false, message: "This Worker has no Email Service binding. Choose Microsoft 365 on Notifications.", httpStatus: null };
      if (!from) return { ok: false, message: "ALERT_FROM isn't set", httpStatus: null };
      const name = secretValue(env, "ALERT_FROM_NAME");
      try {
        await binding.send({ to, from: name ? { email: from, name } : from, subject, text, html });
        return { ok: true, message: sentTo(to), httpStatus: null };
      } catch (error) {
        const code = isRecord(error) && "code" in error ? String(error["code"]) : null;
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, message: code ? `Email Service: ${code}` : `Email Service: ${message}`.slice(0, 200), httpStatus: null };
      }
    },
  };
}

export async function currentMailer(env: Env): Promise<Mailer> {
  return mailerFor(env, await loadEmailDelivery(env));
}
