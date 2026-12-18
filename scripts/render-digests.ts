// Renders the email-default, email-mixed, and email-source-only digest samples (spec 13.3, 14 phase 2)
// into docs/ux/screenshots/ for review. Run with `npm run digests`.
import { mkdirSync, writeFileSync } from "node:fs";
import { NEEDS_ACTION, daysLeft } from "../shared/credentials.ts";
import { renderDigest, type CredentialDigestItem, type DigestItem, type SourceDigestItem } from "../shared/digest.ts";
import { TYPE_LABEL } from "../shared/labels.ts";
import { buildWorld } from "../src/api/fixtures/world";
import type { CredentialDetail } from "../src/api/types";

const APP_URL = "https://credential-expiry.example.com";
const OUT = "docs/ux/screenshots";
// The default fixture's last scan; the digest goes out a few seconds after it starts.
const SCAN_AT = "2026-12-10T18:00:00.000Z";
const SENT_AT = Date.parse(SCAN_AT) + 7_000;
const utcDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function attentionReason(c: CredentialDetail): string {
  const leak = c.serviceToken?.leak;
  if (leak) return `Leak reported by ${leak.reporter} on ${utcDate.format(new Date(leak.reportedAt))} UTC`;
  if (c.certificate) return `Certificate renewal failing: ${c.certificate.packStatus.replace(/_/g, " ")}`;
  return c.statusReason ?? "Needs attention";
}

function credentialItem(c: CredentialDetail, n: number, resent = false): CredentialDigestItem {
  const status = c.status as CredentialDigestItem["status"];
  const left = daysLeft(c.expiresAt, SENT_AT);
  const threshold =
    status === "expiring" && left !== null ? (c.effectiveThresholds.filter((t) => t >= left).sort((a, b) => a - b)[0] ?? null) : null;
  return {
    kind: status === "expired" ? "expired" : status === "attention" ? "attention" : "threshold",
    alertId: `alr_sample${String(n).padStart(3, "0")}`,
    thresholdDays: threshold,
    status,
    reason: status === "attention" ? attentionReason(c) : null,
    credential: {
      id: c.id,
      type: c.type,
      typeLabel: TYPE_LABEL[c.type],
      name: c.name ?? "Unnamed token",
      cloudflareId: c.cloudflareId,
      scope: { kind: c.scope.kind, id: c.scope.id, label: c.scope.label ?? c.scope.id },
      zoneName: c.zoneName,
    },
    expiresAt: c.expiresAt,
    cloudflareUrl: c.cloudflareUrl,
    resent,
  };
}

const sourceItem = (n: number, resent = false): SourceDigestItem => ({
  kind: "source_failing",
  alertId: `alr_source${String(n).padStart(3, "0")}`,
  source: { id: "staging", label: "Acme - Staging", kind: "account", secretName: "SCAN_TOKEN_STAGING" },
  resource: "Advanced certificates",
  failures: 2,
  error: "HTTP 403 Forbidden (code 10000: Authentication error)",
  resent,
});

const world = buildWorld("default");
const needsAction = world.credentials.filter((c) => NEEDS_ACTION.has(c.status) && !c.muted && !c.removedAt);
const items = needsAction.map((c, i) => credentialItem(c, i + 1));

const samples: Record<string, DigestItem[]> = {
  "email-default": items,
  "email-mixed": [
    ...needsAction.slice(0, 3).map((c, i) => credentialItem(c, i + 1, i < 2)),
    sourceItem(1),
  ],
  "email-source-only": [sourceItem(1)],
};

mkdirSync(OUT, { recursive: true });
const leakUrls = world.credentials.flatMap((c) => (c.serviceToken?.leak?.url ? [c.serviceToken.leak.url] : []));
for (const [name, digestItems] of Object.entries(samples)) {
  const digest = renderDigest({ appUrl: APP_URL, scanRunId: "run_2026121018", scanAt: SCAN_AT, now: SENT_AT, items: digestItems });
  const all = digest.text + digest.html + JSON.stringify(digest.webhook);
  const leaked = leakUrls.filter((url) => all.includes(url));
  if (leaked.length || /cf(at|ut|k)_[A-Za-z0-9]{40}|cfast_[A-Za-z0-9]{40}/.test(all)) {
    throw new Error(`${name} contains a leak report URL or token value`);
  }
  writeFileSync(`${OUT}/${name}.html`, digest.html);
  writeFileSync(`${OUT}/${name}.txt`, `Subject: ${digest.subject}\n\n${digest.text}\n`);
  writeFileSync(`${OUT}/${name}-webhook.json`, `${JSON.stringify(digest.webhook, null, 2)}\n`);
  console.log(`${name}: ${digestItems.length} ${digestItems.length === 1 ? "alert" : "alerts"} · ${digest.subject}`);
}
