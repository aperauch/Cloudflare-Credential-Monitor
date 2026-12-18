// Digest delivery (spec 4.2 "Alert rules", 5.10): at most one digest per enabled channel per scan, containing
// every alert not yet delivered plus that channel's failed deliveries from the last 7 days.
import type { TestResult } from "../../shared/api.ts";
import { renderDigest, type CredentialDigestItem, type DigestItem, type SourceDigestItem } from "../../shared/digest.ts";
import { TYPE_LABEL } from "../../shared/labels.ts";
import { decryptSecret, signBody } from "../crypto.ts";
import { currentMailer, type Mailer, type SendResult } from "../email.ts";
import { RETRY_WINDOW_MS, batch, nowIso, parseJson } from "../lib.ts";
import { createLogger, type Logger } from "../log.ts";
import type { AlertSubjectJson } from "../views.ts";

export interface ChannelDbRow {
  id: string;
  name: string;
  type: "email" | "webhook";
  enabled: number;
  recipients: string | null;
  webhook_url: string | null;
  webhook_url_display: string | null;
  auth_header_name: string | null;
  auth_header_value: string | null;
  signing_secret: string | null;
  last_delivery: string | null;
  created_at: string;
  updated_by: string;
  updated_at: string;
  deleted_at: string | null;
}

interface PendingAlert {
  id: string;
  created_at: string;
  kind: "threshold" | "expired" | "attention" | "source_failing";
  threshold_days: number | null;
  expires_at: string | null;
  reason: string | null;
  subject: string;
}

export type { SendResult };

const WEBHOOK_TIMEOUT_MS = 10_000;
const MAX_URL_LENGTH = 2000;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
// Names that only resolve inside private networks.
const INTERNAL_SUFFIXES = ["localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "home.arpa"];

/**
 * Why a webhook URL can't be used, or null. Only https:// URLs on public hostnames are allowed: no IP literals,
 * internal names, or credentials in the URL (decision 52). The URL parser normalizes numeric hosts to dotted IPv4.
 */
export function webhookUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a URL that starts with https://.";
  }
  if (url.protocol !== "https:" || value.length > MAX_URL_LENGTH) return "Enter a URL that starts with https://.";
  if (url.username || url.password) return "Put credentials in the auth header, not the URL.";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || IPV4.test(host) || !host.includes(".") || INTERNAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) {
    return "Use a public hostname, not an IP address or internal name.";
  }
  return null;
}

function appUrl(env: Env): string {
  return env.APP_URL.replace(/\/$/, "");
}

function toDigestItem(alert: PendingAlert, resent: boolean): DigestItem {
  const s = parseJson<AlertSubjectJson & { resource?: string | null; failures?: number }>(alert.subject, { kind: "source", id: "" });
  if (alert.kind === "source_failing") {
    const item: SourceDigestItem = {
      kind: "source_failing",
      alertId: alert.id,
      source: { id: s.id, label: s.label ?? s.id, kind: s.sourceKind ?? "account", secretName: s.secretName ?? "" },
      resource: s.resource ?? null,
      failures: s.failures ?? 2,
      error: alert.reason ?? "Scan failed",
      resent,
    };
    return item;
  }
  const type = s.type ?? "account_token";
  const item: CredentialDigestItem = {
    kind: alert.kind,
    alertId: alert.id,
    thresholdDays: alert.threshold_days,
    status: alert.kind === "attention" ? "attention" : alert.kind === "expired" ? "expired" : "expiring",
    reason: alert.reason,
    credential: {
      id: s.id,
      type,
      typeLabel: TYPE_LABEL[type],
      name: s.name ?? "Unnamed token",
      cloudflareId: s.cloudflareId ?? "",
      scope: { kind: s.scope?.kind ?? "account", id: s.scope?.id ?? "", label: s.scope?.label ?? s.scopeLabel ?? "" },
      zoneName: s.zoneName ?? null,
    },
    expiresAt: alert.expires_at,
    cloudflareUrl: s.cloudflareUrl ?? "",
    resent,
  };
  return item;
}

interface WebhookTarget {
  url: string;
  authHeaderName: string | null;
  authHeaderValue: string | null;
  signingSecret: string | null;
}

async function sendWebhook(target: WebhookTarget, payload: unknown): Promise<SendResult> {
  // Checked again at send time: channels saved before decision 52 weren't held to these rules.
  const problem = webhookUrlProblem(target.url);
  if (problem) return { ok: false, message: `Not sent. ${problem}`, httpStatus: null };
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "credential-expiry-monitor/1" };
  if (target.authHeaderName && target.authHeaderValue) headers[target.authHeaderName] = target.authHeaderValue;
  if (target.signingSecret) headers["X-Signature-256"] = await signBody(target.signingSecret, body);
  try {
    const response = await fetch(target.url, { method: "POST", headers, body, signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS), redirect: "manual" });
    const message = `HTTP ${response.status} ${response.statusText}`.trim();
    await response.body?.cancel();
    return { ok: response.status >= 200 && response.status < 300, message, httpStatus: response.status };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, message: timedOut ? "Timed out after 10 s" : `Couldn't connect: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200), httpStatus: null };
  }
}

export async function webhookTarget(env: Env, channel: Pick<ChannelDbRow, "webhook_url" | "auth_header_name" | "auth_header_value" | "signing_secret">): Promise<WebhookTarget> {
  return {
    url: (await decryptSecret(env, channel.webhook_url)) ?? "",
    authHeaderName: channel.auth_header_name,
    authHeaderValue: await decryptSecret(env, channel.auth_header_value),
    signingSecret: await decryptSecret(env, channel.signing_secret),
  };
}

async function sendDigest(env: Env, mailer: Mailer | null, channel: ChannelDbRow, items: DigestItem[], scanRunId: string, scanAt: string): Promise<SendResult> {
  const digest = renderDigest({ appUrl: appUrl(env), scanRunId, scanAt, now: Date.now(), items });
  if (channel.type === "email") {
    // Decision 58: Cloudflare Email Service or Microsoft 365, as chosen on Notifications.
    try {
      const m = mailer ?? (await currentMailer(env));
      return await m.send(parseJson<string[]>(channel.recipients, []), digest.subject, digest.text, digest.html);
    } catch (error) {
      // A failure here must not stop the other channels, or leave claimed deliveries pending.
      return { ok: false, message: error instanceof Error ? `Couldn't send: ${error.message}`.slice(0, 200) : "Couldn't send the email", httpStatus: null };
    }
  }
  try {
    return await sendWebhook(await webhookTarget(env, channel), digest.webhook);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Couldn't read the channel's settings", httpStatus: null };
  }
}

/** The test email for channels and for email delivery itself (decision 58). */
export function testEmail(env: Env, provider: Mailer["provider"]): { subject: string; text: string; html: string } {
  const url = appUrl(env);
  const how = provider === "microsoft365" ? "through Microsoft 365" : "through Cloudflare Email Service";
  const line = `This is a test from Credential expiry monitor, sent ${how}. Alerts for expiring Cloudflare credentials will reach this address.`;
  return {
    subject: "Test from Credential expiry monitor",
    text: `${line}\n\nManage notifications: ${url}/notifications`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.5;color:#1d1d1f;padding:24px"><p>${line}</p><p><a href="${url}/notifications" style="color:#0055dc">Manage notifications</a></p></body></html>`,
  };
}

/** Sends a test message to a channel or an unsaved draft (spec 5.9.1). */
export async function sendTest(env: Env, channel: { type: "email" | "webhook"; recipients: string[]; webhook: WebhookTarget | null }): Promise<TestResult> {
  const at = nowIso();
  const url = appUrl(env);
  let result: SendResult;
  if (channel.type === "email") {
    const mailer = await currentMailer(env);
    const mail = testEmail(env, mailer.provider);
    result = await mailer.send(channel.recipients, mail.subject, mail.text, mail.html);
  } else if (!channel.webhook?.url) {
    result = { ok: false, message: "No URL set", httpStatus: null };
  } else {
    result = await sendWebhook(channel.webhook, {
      type: "credential_expiry.test",
      version: 1,
      sent_at: at,
      dashboard_url: `${url}/`,
      message: "Test from Credential expiry monitor",
    });
  }
  return { ...result, at };
}

export interface DeliveryOutcome {
  attempted: number;
  sent: number;
  failed: number;
  delivered: number;
}

/**
 * Sends digests. `retryOnly` (Alert history "Retry failed deliveries") resends failed deliveries without
 * picking up alerts that haven't gone out yet.
 */
export async function deliverDigests(
  db: D1Database,
  env: Env,
  scanRunId: string,
  scanAt: string,
  retryOnly = false,
  beat: () => Promise<void> = async () => {},
  log: Logger = createLogger(),
): Promise<DeliveryOutcome> {
  const now = Date.now();
  const windowStart = nowIso(now - RETRY_WINDOW_MS);
  const outcome: DeliveryOutcome = { attempted: 0, sent: 0, failed: 0, delivered: 0 };

  await db.batch([
    // A run that stopped between claiming and sending leaves pending deliveries; retry them like failures.
    db
      .prepare(
        `UPDATE alert_deliveries SET status = 'failed', error = 'Interrupted before sending'
         WHERE status = 'pending' AND attempted_at IS NULL AND alert_id IN (SELECT id FROM alerts WHERE created_at < ?)`,
      )
      .bind(nowIso(now - 10 * 60 * 1000)),
    db
      .prepare(
        `UPDATE alert_deliveries SET gave_up = 1, error = 'Gave up after 7 days'
         WHERE status = 'failed' AND gave_up = 0 AND alert_id IN (SELECT id FROM alerts WHERE created_at < ?)`,
      )
      .bind(windowStart),
    db
      .prepare(
        `UPDATE alerts SET final_error = 'No channel was on'
         WHERE skip_reason IS NULL AND final_error IS NULL AND created_at < ?
           AND NOT EXISTS (SELECT 1 FROM alert_deliveries d WHERE d.alert_id = alerts.id)`,
      )
      .bind(windowStart),
  ]);

  const channels = (await db.prepare("SELECT * FROM channels WHERE enabled = 1 AND deleted_at IS NULL ORDER BY created_at").all<ChannelDbRow>()).results;
  if (channels.length === 0) return outcome;
  const mailer = channels.some((c) => c.type === "email") ? await currentMailer(env) : null;

  const fresh = retryOnly
    ? []
    : (
        await db
          .prepare(
            `SELECT a.id, a.created_at, a.kind, a.threshold_days, a.expires_at, a.reason, a.subject FROM alerts a
             WHERE a.skip_reason IS NULL AND a.final_error IS NULL AND a.created_at >= ?
               AND NOT EXISTS (SELECT 1 FROM alert_deliveries d WHERE d.alert_id = a.id)
             ORDER BY a.created_at`,
          )
          .bind(windowStart)
          .all<PendingAlert>()
      ).results;
  const delivered = new Set<string>();

  for (const channel of channels) {
    const retries = (
      await db
        .prepare(
          `SELECT a.id, a.created_at, a.kind, a.threshold_days, a.expires_at, a.reason, a.subject FROM alert_deliveries d
           JOIN alerts a ON a.id = d.alert_id
           WHERE d.channel_id = ? AND d.status = 'failed' AND d.gave_up = 0 AND a.skip_reason IS NULL AND a.created_at >= ?`,
        )
        .bind(channel.id, windowStart)
        .all<PendingAlert>()
    ).results;
    const all = [...fresh.map((a) => ({ alert: a, resent: false })), ...retries.map((a) => ({ alert: a, resent: true }))];
    if (all.length === 0) continue;

    // Claim: delivery rows exist (pending) before the send, so a crash leaves a visible pending state.
    await batch(
      db,
      fresh.map((a) =>
        db
          .prepare("INSERT OR IGNORE INTO alert_deliveries (alert_id, channel_id, channel_name, status) VALUES (?, ?, ?, 'pending')")
          .bind(a.id, channel.id, channel.name),
      ),
    );

    await beat();
    const result = await sendDigest(env, mailer, channel, all.map(({ alert, resent }) => toDigestItem(alert, resent)), scanRunId, scanAt);
    if (!result.ok) {
      log.warn(channel.type === "email" ? "email_send_failed" : "webhook_send_failed", {
        channel_id: channel.id,
        ...(channel.type === "email" ? { provider: mailer?.provider ?? null } : {}),
        http_status: result.httpStatus,
      });
    }
    const at = nowIso();
    outcome.attempted += all.length;
    if (result.ok) outcome.sent += all.length;
    else outcome.failed += all.length;
    if (result.ok) for (const { alert } of all) delivered.add(alert.id);

    await batch(db, [
      ...all.map(({ alert }) =>
        db
          .prepare(
            `UPDATE alert_deliveries SET status = ?, error = ?, attempted_at = ?, attempts = attempts + 1, channel_name = ?
             WHERE alert_id = ? AND channel_id = ?`,
          )
          .bind(result.ok ? "sent" : "failed", result.ok ? null : result.message, at, channel.name, alert.id, channel.id),
      ),
      db
        .prepare("UPDATE channels SET last_delivery = ? WHERE id = ?")
        .bind(JSON.stringify({ status: result.ok ? "sent" : "failed", at, error: result.ok ? null : result.message, test: false }), channel.id),
    ]);
  }
  outcome.delivered = delivered.size;
  return outcome;
}
