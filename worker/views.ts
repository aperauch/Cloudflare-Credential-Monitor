// D1 rows → API contract (13.2). Status is worked out per request (spec 4.2 "Time left").
import type { AlertRow, AlertSummary, CredentialDetail, CredentialRow, Delivery, Mute, UsageSummary } from "../shared/api.ts";
import {
  COVERED_REASON,
  MANAGED_CERT_TYPES,
  DAY_MS,
  isCertificate,
  daysLeft,
  deriveStatus,
  effectiveThresholds,
  nextCronSlot,
  renewalWindowDays,
  type CredentialType,
  type StatusInput,
  type Thresholds,
} from "../shared/credentials.ts";
import { cloudflareUrl } from "../shared/labels.ts";
import { RETRY_WINDOW_MS, nextScheduledAt, parseJson } from "./lib.ts";
import { emptySummary, usageContext, usageCovers, usageDetail, usageSummaries, type UsageContext } from "./usage-views.ts";

export interface CredentialDbRow {
  id: string;
  type: CredentialType;
  cloudflare_id: string;
  scope_kind: "account" | "user";
  scope_id: string;
  scope_label: string | null;
  account_id: string | null;
  zone_id: string | null;
  zone_name: string | null;
  source_id: string;
  name: string | null;
  identifier: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string | null;
  cloudflare_state: string | null;
  owner: string | null;
  details: string;
  search_text: string;
  first_seen_at: string;
  last_seen_at: string;
  removed_at: string | null;
  removed_reason: "source_removed" | null;
  not_refreshed: string | null;
  attention_since: string | null;
  m_by: string | null;
  m_at: string | null;
  m_reason: Mute["reason"] | null;
  m_note: string | null;
  m_until: string | null;
}

export const CREDENTIAL_SELECT = `SELECT c.*, m.muted_by AS m_by, m.muted_at AS m_at, m.reason AS m_reason, m.note AS m_note, m.until AS m_until
  FROM credentials c LEFT JOIN mutes m ON m.credential_id = c.id`;

interface Details {
  token?: { prefix: string | null; suffix: string | null; permissions: string[]; ipRanges: number; notBefore: string | null; modifiedAt?: string | null };
  serviceToken?: {
    clientId: string;
    duration: string;
    tags: Record<string, string>;
    enabled?: boolean;
    leak: { reportedAt: string; reporter: string; url: string | null } | null;
  };
  certificate?: NonNullable<CredentialDetail["certificate"]>;
  uploadedCertificate?: NonNullable<CredentialDetail["uploadedCertificate"]>;
}

export const details = (row: CredentialDbRow) => parseJson<Details>(row.details, {});

export function statusInput(row: CredentialDbRow): StatusInput {
  const d = details(row);
  return {
    type: row.type,
    expiresAt: row.expires_at,
    removedAt: row.removed_at,
    tokenStatus: d.token ? row.cloudflare_state : null,
    enabled: d.serviceToken ? d.serviceToken.enabled !== false : null,
    leakReportedAt: d.serviceToken?.leak?.reportedAt ?? null,
    packStatus: d.certificate?.packStatus ?? null,
    validationErrors: d.certificate?.validationErrors ?? [],
    validityDays: d.certificate?.validityDays ?? null,
    certState: d.uploadedCertificate?.state ?? null,
    coveredUntil: d.certificate?.coveredBy?.expiresAt ?? null,
  };
}

/** Status reason shown in the list tooltip and detail banner. */
function reasonFor(row: CredentialDbRow, status: string, fallback: string | null): string | null {
  const d = details(row);
  if (status === "attention" && d.serviceToken?.leak) return `Leak reported by ${d.serviceToken.leak.reporter}`;
  if (fallback === COVERED_REASON && d.certificate?.coveredBy) return `Covered by ${d.certificate.coveredBy.hosts.join(", ")}`;
  return fallback;
}

export function mutedNow(row: CredentialDbRow, now: number): boolean {
  return Boolean(row.m_reason) && (!row.m_until || Date.parse(row.m_until) > now);
}

export interface UsageLookup {
  ctx: UsageContext | null;
  summaries: Map<string, UsageSummary>;
}

export function toCredentialRow(
  row: CredentialDbRow,
  thresholds: Thresholds,
  now: number,
  scannerTokenIds: Set<string>,
  usage: UsageLookup | null = null,
): CredentialRow {
  const { status, reason } = deriveStatus(statusInput(row), thresholds, now);
  const token = details(row).token;
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    identifier: row.identifier,
    scope: { kind: row.scope_kind, id: row.scope_id, label: row.scope_label },
    zoneName: row.zone_name,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    lastUsedApplicable: !isCertificate(row.type),
    status,
    statusReason: reasonFor(row, status, reason),
    muted: mutedNow(row, now),
    notRefreshed: Boolean(row.not_refreshed),
    lastSeenAt: row.last_seen_at,
    isScannerToken: (row.type === "account_token" || row.type === "user_token") && scannerTokenIds.has(row.cloudflare_id),
    owner: row.owner,
    cloudflareId: row.cloudflare_id,
    searchText: row.search_text,
    cloudflareUrl: cloudflareUrl(row.type, row.account_id ?? row.scope_id, row.zone_name),
    createdAt: row.created_at,
    modifiedAt: token?.modifiedAt ?? null,
    permissions: token ? { names: token.permissions.slice(0, 2), total: token.permissions.length } : null,
    usage:
      usage && usageCovers(usage.ctx, row.type, row.scope_id) ? (usage.summaries.get(row.cloudflare_id) ?? emptySummary()) : null,
  };
}

// ---------------------------------------------------------------- alerts

export interface AlertDbRow {
  id: string;
  created_at: string;
  kind: AlertSummary["kind"];
  credential_id: string | null;
  source_id: string | null;
  threshold_days: number | null;
  expires_at: string | null;
  skip_reason: "superseded" | "renewed" | null;
  superseded_by: number | null;
  reason: string | null;
  subject: string;
  final_error: string | null;
  status: AlertSummary["status"];
}

/** Alert status from its deliveries, first match wins (spec 4.2 "Alert status"). */
export const ALERT_SELECT = `WITH d AS (
    SELECT alert_id, COUNT(*) AS n, SUM(status = 'sent') AS sent, SUM(status = 'failed') AS failed, SUM(status = 'pending') AS pending
    FROM alert_deliveries GROUP BY alert_id
  )
  SELECT a.*, CASE
    WHEN a.skip_reason IS NOT NULL THEN 'skipped'
    WHEN COALESCE(d.pending, 0) > 0 THEN 'pending'
    WHEN d.n IS NULL AND a.final_error IS NOT NULL THEN 'failed'
    WHEN d.n IS NULL THEN 'pending'
    WHEN d.sent = d.n THEN 'sent'
    WHEN d.failed = d.n THEN 'failed'
    ELSE 'partial' END AS status
  FROM alerts a LEFT JOIN d ON d.alert_id = a.id`;

interface DeliveryDbRow {
  alert_id: string;
  channel_id: string;
  channel_name: string;
  status: Delivery["status"];
  error: string | null;
  attempted_at: string | null;
  attempts: number;
  gave_up: number;
  deleted_at: string | null;
}

export async function deliveriesFor(db: D1Database, alertIds: string[]): Promise<Map<string, (Delivery & { gaveUp: boolean })[]>> {
  const map = new Map<string, (Delivery & { gaveUp: boolean })[]>();
  if (alertIds.length === 0) return map;
  const rows = await db
    .prepare(
      `SELECT d.*, ch.deleted_at FROM alert_deliveries d LEFT JOIN channels ch ON ch.id = d.channel_id
       WHERE d.alert_id IN (SELECT value FROM json_each(?)) ORDER BY d.channel_name`,
    )
    .bind(JSON.stringify(alertIds))
    .all<DeliveryDbRow>();
  for (const r of rows.results) {
    const list = map.get(r.alert_id) ?? [];
    list.push({
      channelId: r.channel_id,
      channelName: r.channel_name,
      channelDeleted: Boolean(r.deleted_at),
      status: r.status,
      error: r.error,
      attemptedAt: r.attempted_at,
      attempts: r.attempts,
      gaveUp: Boolean(r.gave_up),
    });
    map.set(r.alert_id, list);
  }
  return map;
}

export function toAlertSummary(row: AlertDbRow, deliveries: (Delivery & { gaveUp: boolean })[], now: number): AlertSummary {
  const retryable =
    (row.status === "failed" || row.status === "partial") &&
    now - Date.parse(row.created_at) < RETRY_WINDOW_MS &&
    deliveries.some((d) => d.status === "failed" && !d.gaveUp);
  return {
    id: row.id,
    createdAt: row.created_at,
    kind: row.kind,
    thresholdDays: row.threshold_days,
    status: row.status,
    skipReason: row.skip_reason,
    supersededBy: row.superseded_by,
    deliveries: deliveries.map(({ gaveUp: _gaveUp, ...d }) => d),
    nextRetryAt: retryable ? nextScheduledAt(now) : null,
    expiresAt: row.expires_at,
  };
}

export interface AlertSubjectJson {
  kind: "credential" | "source";
  id: string;
  name?: string;
  label?: string;
  type?: CredentialType;
  scopeLabel?: string | null;
  scope?: { kind: "account" | "user"; id: string; label: string | null };
  cloudflareId?: string;
  zoneName?: string | null;
  cloudflareUrl?: string;
  sourceKind?: "account" | "user";
  secretName?: string;
}

export function toAlertRow(row: AlertDbRow, deliveries: (Delivery & { gaveUp: boolean })[], now: number, removedIds: Set<string>): AlertRow {
  const s = parseJson<AlertSubjectJson>(row.subject, { kind: "source", id: row.source_id ?? "", label: "Unknown" });
  return {
    ...toAlertSummary(row, deliveries, now),
    subject:
      s.kind === "credential"
        ? {
            kind: "credential",
            id: s.id,
            name: s.name ?? "Unnamed token",
            type: s.type ?? "account_token",
            scopeLabel: s.scopeLabel ?? null,
            removed: removedIds.has(s.id),
          }
        : { kind: "source", id: s.id, label: s.label ?? s.id },
    expiresAt: row.expires_at,
  };
}

// ---------------------------------------------------------------- detail

/** Decision 64: links the covering certificate to its own credential, when the monitor has it. */
async function withCoveringCredential(
  db: D1Database,
  row: CredentialDbRow,
  certificate: NonNullable<CredentialDetail["certificate"]>,
): Promise<NonNullable<CredentialDetail["certificate"]>> {
  const covered = certificate.coveredBy;
  if (!covered) return certificate;
  const credentialId = await db
    .prepare("SELECT id FROM credentials WHERE type = 'certificate' AND scope_id = ? AND cloudflare_id = ? AND removed_at IS NULL")
    .bind(row.scope_id, covered.packId)
    .first<string>("id");
  return { ...certificate, coveredBy: { ...covered, credentialId: credentialId ?? null } };
}

export async function toCredentialDetail(
  db: D1Database,
  row: CredentialDbRow,
  thresholds: Thresholds,
  now: number,
  scannerTokenIds: Set<string>,
): Promise<CredentialDetail> {
  const ctx = await usageContext(db);
  const isToken = row.type === "account_token" || row.type === "user_token";
  const covered = usageCovers(ctx, row.type, row.scope_id);
  const summaries = isToken && covered && ctx ? await usageSummaries(db, ctx) : new Map<string, UsageSummary>();
  const base = toCredentialRow(row, thresholds, now, scannerTokenIds, { ctx, summaries });
  const d = details(row);
  const validity = d.certificate?.validityDays ?? null;
  const effective = effectiveThresholds(row.type, thresholds, validity);
  const left = daysLeft(row.expires_at, now);

  const alertRows = await db
    .prepare(`${ALERT_SELECT} WHERE a.credential_id = ? AND a.skip_reason IS NULL ORDER BY a.created_at DESC, a.id DESC LIMIT 20`)
    .bind(row.id)
    .all<AlertDbRow>();
  // Skipped alerts are left out here, as in Alert history's "All" view, so the counts match "View all alerts".
  const total = await db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE credential_id = ? AND skip_reason IS NULL").bind(row.id).first<number>("n");
  const deliveries = await deliveriesFor(db, alertRows.results.map((a) => a.id));
  const expirySent = await db
    .prepare(
      `SELECT MIN(d.attempted_at) AS at FROM alerts a JOIN alert_deliveries d ON d.alert_id = a.id
       WHERE a.credential_id = ? AND a.kind = 'expired' AND d.status = 'sent' AND COALESCE(a.expires_at, '') = COALESCE(?, '')`,
    )
    .bind(row.id, row.expires_at)
    .first<string | null>("at");

  // The next threshold to cross; daysLeft ≤ T once less than T + 1 days remain.
  const next = left !== null && left >= 0 ? effective.find((t) => t < left) : undefined;
  const muted = base.muted;
  const nextAlert =
    next !== undefined && row.expires_at && !muted && !row.removed_at && base.status !== "disabled" && row.cloudflare_state !== "disabled"
      ? { thresholdDays: next, at: new Date(nextCronSlot(Date.parse(row.expires_at) - (next + 1) * DAY_MS + 1)).toISOString() }
      : null;
  const notRefreshed = parseJson<CredentialDetail["notRefreshedReason"]>(row.not_refreshed, null);

  return {
    ...base,
    cloudflareState: row.cloudflare_state,
    createdAt: row.created_at,
    removedAt: row.removed_at,
    removedReason: row.removed_at ? (row.removed_reason === "source_removed" ? "source_removed" : "not_found") : null,
    mute:
      muted && row.m_reason
        ? { by: row.m_by ?? "", at: row.m_at ?? "", reason: row.m_reason, note: row.m_note, until: row.m_until }
        : null,
    effectiveThresholds: effective,
    renewalWindowDays: MANAGED_CERT_TYPES.has(row.type) ? renewalWindowDays(validity) : null,
    nextAlert,
    expiryAlertSentAt: expirySent ?? null,
    notRefreshedReason: notRefreshed,
    ...(d.token ? { token: d.token } : {}),
    ...(d.serviceToken
      ? {
          serviceToken: {
            clientId: d.serviceToken.clientId,
            duration: d.serviceToken.duration,
            tags: d.serviceToken.tags,
            leak: d.serviceToken.leak,
          },
        }
      : {}),
    ...(d.certificate ? { certificate: await withCoveringCredential(db, row, d.certificate) } : {}),
    ...(d.uploadedCertificate ? { uploadedCertificate: d.uploadedCertificate } : {}),
    alerts: alertRows.results.map((a) => toAlertSummary(a, deliveries.get(a.id) ?? [], now)),
    alertsTotal: total ?? 0,
    ...(isToken
      ? {
          usageDetail: await usageDetail(
            db,
            ctx,
            row.cloudflare_id,
            covered,
            row.removed_reason === "source_removed"
              ? "Its source was removed from the monitor, so usage isn't read anymore."
              : row.type === "user_token"
                ? "Usage comes from account audit logs. Add Account Settings Read to an account source's token."
                : "Add Account Settings Read to this account's scanning token to see who uses this token, from where, and how often.",
          ),
        }
      : {}),
  };
}
