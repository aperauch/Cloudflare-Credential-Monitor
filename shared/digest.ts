// Alert digest email and webhook payload from docs/ux/ux-spec.md section 5.10.
// Shared so the samples reviewed in phase 2 are exactly what the Worker sends in phase 4.
import type { CredentialType } from "./credentials.ts";

export type DigestKind = "threshold" | "expired" | "attention" | "source_failing";

export interface CredentialDigestItem {
  kind: "threshold" | "expired" | "attention";
  alertId: string;
  thresholdDays: number | null;
  status: "attention" | "expired" | "expiring";
  reason: string | null;
  credential: {
    id: string;
    type: CredentialType;
    typeLabel: string;
    name: string;
    cloudflareId: string;
    scope: { kind: "account" | "user"; id: string; label: string };
    zoneName: string | null;
  };
  expiresAt: string | null;
  cloudflareUrl: string;
  resent: boolean;
}

export interface SourceDigestItem {
  kind: "source_failing";
  alertId: string;
  source: { id: string; label: string; kind: "account" | "user"; secretName: string };
  resource: string | null;
  failures: number;
  error: string;
  resent: boolean;
}

export type DigestItem = CredentialDigestItem | SourceDigestItem;

export interface DigestInput {
  appUrl: string;
  scanRunId: string;
  scanAt: string;
  now: number;
  items: DigestItem[];
}

export interface Digest {
  subject: string;
  text: string;
  html: string;
  webhook: unknown;
}

const DAY = 86_400_000;
const MAX_BLOCKS = 50;
const utc = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const utcTime = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const rel = new Intl.RelativeTimeFormat("en-US", { numeric: "always" });

function relative(iso: string, now: number): string {
  const diff = Date.parse(iso) - now;
  const days = Math.floor(Math.abs(diff) / DAY);
  if (days >= 1) return rel.format(diff < 0 ? -days : days, "day");
  const hours = Math.max(1, Math.floor(Math.abs(diff) / 3_600_000));
  return rel.format(diff < 0 ? -hours : hours, "hour");
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const URGENCY = { attention: 0, expired: 1, expiring: 2 } as const;

function sortCredentials(items: CredentialDigestItem[]): CredentialDigestItem[] {
  return [...items].sort((a, b) => {
    const g = URGENCY[a.status] - URGENCY[b.status];
    if (g) return g;
    const ta = a.expiresAt ? Date.parse(a.expiresAt) : Infinity;
    const tb = b.expiresAt ? Date.parse(b.expiresAt) : Infinity;
    return a.status === "expired" ? tb - ta : ta - tb;
  });
}

interface Block {
  lines: [title: string, detail: string, status: string];
  links: { label: string; url: string }[];
}

function credentialBlock(item: CredentialDigestItem, input: DigestInput): Block {
  const c = item.credential;
  const line2 = `${c.typeLabel} · ${c.scope.label}${c.zoneName ? ` · ${c.zoneName}` : ""}`;
  const date = item.expiresAt ? `${utc.format(new Date(item.expiresAt))} UTC` : "";
  let line1: string;
  let line3: string;
  if (item.kind === "attention") {
    line1 = `Needs attention: ${c.name}`;
    line3 = `${item.reason ?? "Needs attention"}${item.expiresAt ? ` · Expires ${date}` : ""}`;
  } else if (!item.expiresAt) {
    // Threshold and expiry alerts always have an expiry; this keeps the types honest.
    line1 = `${item.kind === "expired" ? "Expired" : "Expiring"}: ${c.name}`;
    line3 = item.kind === "expired" ? "Expired" : "Expiring soon";
  } else if (item.kind === "expired") {
    line1 = `Expired: ${c.name}`;
    line3 = `Expired ${relative(item.expiresAt, input.now)} (${date})`;
  } else {
    line1 = `Expiring: ${c.name}`;
    line3 = `Expires ${relative(item.expiresAt, input.now)} (${date})`;
  }
  return {
    lines: [line1, line2, line3],
    links: [
      { label: "View in dashboard", url: `${input.appUrl}/credentials/${c.id}` },
      { label: "Open in Cloudflare", url: item.cloudflareUrl },
    ],
  };
}

function sourceBlock(item: SourceDigestItem, input: DigestInput): Block {
  return {
    lines: [
      `Source failing: ${item.source.label}`,
      // Dashboard user tokens (decision 56) have no Worker secret.
      `${item.source.kind === "account" ? "Account" : "User"} source · ${item.source.secretName || "added on the Sources page"}`,
      `${item.resource ?? "Every resource"} failed in ${item.failures} scans in a row: ${item.error}`,
    ],
    links: [{ label: "View sources", url: `${input.appUrl}/sources` }],
  };
}

function subjectFor(credentials: CredentialDigestItem[], sources: SourceDigestItem[]): string {
  const expired = credentials.filter((i) => i.status === "expired").length;
  const attention = credentials.filter((i) => i.status === "attention").length;
  const expiring = credentials.filter((i) => i.status === "expiring").length;
  const parts = [
    expired && `${expired} expired`,
    attention && `${attention} ${attention === 1 ? "needs" : "need"} attention`,
    expiring && `${expiring} expiring`,
    sources.length && `${sources.length} ${sources.length === 1 ? "source" : "sources"} failing`,
  ].filter(Boolean);
  return `Cloudflare credentials: ${parts.join(", ")}`;
}

export function renderDigest(input: DigestInput): Digest {
  const credentials = sortCredentials(input.items.filter((i): i is CredentialDigestItem => i.kind !== "source_failing"));
  const sources = input.items.filter((i): i is SourceDigestItem => i.kind === "source_failing");
  const resent = input.items.filter((i) => i.resent).length;
  const shown = credentials.slice(0, MAX_BLOCKS);
  const extra = credentials.length - shown.length;
  const scanTime = `${utcTime.format(new Date(input.scanAt))} UTC`;

  const sections: { heading: string; blocks: Block[]; tail?: string }[] = [];
  if (credentials.length) {
    sections.push({
      heading: credentials.length === 1 ? "1 credential needs action" : `${credentials.length} credentials need action`,
      blocks: shown.map((item) => credentialBlock(item, input)),
      ...(extra > 0 ? { tail: `And ${extra} more: ${input.appUrl}/credentials?view=action` } : {}),
    });
  }
  if (sources.length) {
    sections.push({
      heading: sources.length === 1 ? "1 source has scan errors" : `${sources.length} sources have scan errors`,
      blocks: sources.map((item) => sourceBlock(item, input)),
    });
  }
  const resentLine = resent ? `Includes ${resent} alerts that couldn't be delivered to this channel earlier.` : null;
  const footer = `Sent by Credential expiry monitor after the scan at ${scanTime}. Manage notifications: ${input.appUrl}/notifications`;

  const text = [
    ...sections.flatMap((s) => [
      s.heading,
      "",
      ...s.blocks.flatMap((b) => [...b.lines, ...b.links.map((l) => `${l.label}: ${l.url}`), ""]),
      ...(s.tail ? [s.tail, ""] : []),
    ]),
    ...(resentLine ? [resentLine, ""] : []),
    footer,
  ].join("\n");

  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.5;color:#1d1d1f";
  const subject = subjectFor(credentials, sources);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>
<body style="${font};margin:0;padding:24px">
${sections
  .map(
    (s) => `<h2 style="font-size:18px;font-weight:600;margin:0 0 12px">${escapeHtml(s.heading)}</h2>
${s.blocks
  .map(
    (b) => `<div style="margin:0 0 16px;padding:12px 16px;border:1px solid #e5e5e5;border-radius:8px">
  <div style="font-weight:600">${escapeHtml(b.lines[0])}</div>
  <div style="color:#6e6e73">${escapeHtml(b.lines[1])}</div>
  <div>${escapeHtml(b.lines[2])}</div>
  <div style="margin-top:6px">${b.links.map((l) => `<a href="${escapeHtml(l.url)}" style="color:#0055dc">${escapeHtml(l.label)}</a>`).join(" · ")}</div>
</div>`,
  )
  .join("\n")}
${s.tail ? `<p>${escapeHtml(s.tail)}</p>` : ""}`,
  )
  .join("\n")}
${resentLine ? `<p style="color:#6e6e73">${escapeHtml(resentLine)}</p>` : ""}
<p style="color:#6e6e73;font-size:13px;border-top:1px solid #e5e5e5;padding-top:12px">Sent by Credential expiry monitor after the scan at ${scanTime}. <a href="${escapeHtml(input.appUrl)}/notifications" style="color:#0055dc">Manage notifications</a></p>
</body></html>`;

  const webhook = {
    type: "credential_expiry.digest",
    version: 1,
    scan_run_id: input.scanRunId,
    sent_at: new Date(input.now).toISOString(),
    dashboard_url: `${input.appUrl}/`,
    counts: {
      expired: credentials.filter((i) => i.status === "expired").length,
      attention: credentials.filter((i) => i.status === "attention").length,
      expiring: credentials.filter((i) => i.status === "expiring").length,
      source_failing: sources.length,
    },
    alerts: [
      ...credentials.map((i) => ({
        alert_id: i.alertId,
        kind: i.kind,
        threshold_days: i.thresholdDays,
        status: i.status,
        reason: i.reason,
        resent: i.resent,
        expires_at: i.expiresAt,
        days_left: i.expiresAt ? Math.trunc((Date.parse(i.expiresAt) - input.now) / DAY) : null,
        credential: {
          id: i.credential.id,
          type: i.credential.type,
          name: i.credential.name,
          cloudflare_id: i.credential.cloudflareId,
          scope: i.credential.scope,
          zone_name: i.credential.zoneName,
        },
        source: null,
        dashboard_url: `${input.appUrl}/credentials/${i.credential.id}`,
        cloudflare_url: i.cloudflareUrl,
      })),
      ...sources.map((i) => ({
        alert_id: i.alertId,
        kind: i.kind,
        threshold_days: null,
        status: "source_failing",
        reason: i.error,
        resent: i.resent,
        expires_at: null,
        days_left: null,
        credential: null,
        source: { id: i.source.id, label: i.source.label, kind: i.source.kind, secret_name: i.source.secretName || null },
        dashboard_url: `${input.appUrl}/sources`,
        cloudflare_url: null,
      })),
    ],
  };

  return { subject, text, html, webhook };
}
