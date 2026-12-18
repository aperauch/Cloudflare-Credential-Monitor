// Builds API-shaped fixture records from compact specs, using the shared status rules so the
// sample data follows the same logic as the real API.
import {
  COVERED_REASON,
  DAY_MS,
  DEFAULT_THRESHOLDS,
  MANAGED_CERT_TYPES,
  UPLOADED_CERT_TYPES,
  isCertificate,
  daysLeft,
  deriveStatus,
  effectiveThresholds,
  renewalWindowDays,
  type CredentialType,
} from "../../../shared/credentials.ts";
import { CA_LABEL, cloudflareUrl } from "../../../shared/labels.ts";
import { FIXTURE_NOW } from "../../lib/clock";
import { fixtureUsage } from "./usage";
import type { AlertSummary, Channel, CoveringCertificate, CredentialDetail, CredentialRow, Delivery, Mute, Scope } from "../types";

export const HOUR_MS = 3_600_000;
export const iso = (ms: number) => new Date(ms).toISOString();
export const hoursAgo = (hours: number) => iso(FIXTURE_NOW - hours * HOUR_MS);
export const accountId = (n: number) => n.toString(16).padStart(32, "0");

/** Deterministic pseudo-random numbers so fixtures look the same on every load. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HEX = "0123456789abcdef";
export function hexId(seed: number, length = 32): string {
  const next = rng(seed * 7919 + 17);
  let out = "";
  for (let i = 0; i < length; i++) out += HEX[Math.floor(next() * 16)];
  return out;
}

const B32 = "ABCDEFGHJKMNPQRSTVWXYZ0123456789";
export function credentialId(seed: number): string {
  const next = rng(seed * 104729 + 3);
  let out = "crd_";
  for (let i = 0; i < 16; i++) out += B32[Math.floor(next() * B32.length)];
  return out;
}

/** The time of the cron run (every 6 h, UTC) at or after `ms`. */
export function nextCronSlot(ms: number): number {
  const slot = 6 * HOUR_MS;
  return Math.ceil(ms / slot) * slot;
}

export interface CredentialSpec {
  id?: string;
  type: CredentialType;
  name: string;
  scope: Scope;
  /** Account the credential belongs to (for links). User tokens leave it empty. */
  accountId?: string;
  zone?: string;
  /** Days until expiry; null = never expires. Negative = already expired. */
  days: number | null;
  lastUsedHoursAgo?: number | null;
  createdDaysAgo?: number;
  owner?: string | null;
  muted?: Mute;
  disabled?: boolean;
  leak?: { hoursAgo: number; reporter: string; url: string | null };
  packStatus?: string;
  validationErrors?: string[];
  validityDays?: 14 | 30 | 90 | 365;
  hosts?: string[];
  /** Decision 64: the active certificate that serves this timed-out pack's hostnames. */
  coveredBy?: CoveringCertificate;
  /** Uploaded and issued certificates (decision 41). */
  certState?: string;
  certKind?: string;
  issuer?: string;
  /** Certificate validity in days for uploaded certificates. */
  issuedFor?: number;
  scanner?: boolean;
  notRefreshed?: { sourceLabel: string; error: string; hoursAgo: number };
  removedDaysAgo?: number;
  /** With removedDaysAgo: the source was taken out of SCAN_SOURCES (decision 55) instead of Cloudflare deleting it. */
  sourceRemoved?: boolean;
  permissions?: string[];
  duration?: string;
  tags?: Record<string, string>;
  ipRanges?: number;
  seed: number;
  alertChannels?: Channel[];
  /** Overrides for this credential's generated alerts (newest first). */
  alertOverrides?: Partial<AlertSummary>[];
}

const DEFAULT_PERMISSIONS = ["Workers Scripts Edit", "DNS Edit", "Zone Read", "Account Settings Read"];

function expiryFromDays(days: number): number {
  return FIXTURE_NOW + days * DAY_MS + (days >= 0 ? 5 : -5) * HOUR_MS;
}

function deliveriesFor(channels: Channel[], at: string): Delivery[] {
  return channels.map((channel) => ({
    channelId: channel.id,
    channelName: channel.name,
    channelDeleted: false,
    status: "sent",
    error: null,
    attemptedAt: at,
    attempts: 1,
  }));
}

/** Alerts a credential would have produced so far: one per crossed threshold, plus expiry. */
function generateAlerts(spec: CredentialSpec, expiresAt: string | null, thresholds: number[]): AlertSummary[] {
  if (!expiresAt || spec.removedDaysAgo !== undefined) return [];
  const channels = spec.alertChannels ?? [];
  const expiry = Date.parse(expiresAt);
  const alerts: AlertSummary[] = [];
  const crossed = thresholds.filter((t) => expiry - t * DAY_MS <= FIXTURE_NOW);
  for (const threshold of crossed) {
    const at = iso(nextCronSlot(expiry - threshold * DAY_MS));
    if (Date.parse(at) > FIXTURE_NOW) continue;
    alerts.push({
      id: `alr_${spec.seed}_${threshold}`,
      createdAt: at,
      kind: "threshold",
      thresholdDays: threshold,
      status: "sent",
      skipReason: null,
      supersededBy: null,
      deliveries: deliveriesFor(channels, at),
      nextRetryAt: null,
    });
  }
  if (expiry <= FIXTURE_NOW) {
    const at = iso(nextCronSlot(expiry));
    if (Date.parse(at) <= FIXTURE_NOW) {
      alerts.push({
        id: `alr_${spec.seed}_expired`,
        createdAt: at,
        kind: "expired",
        thresholdDays: 0,
        status: "sent",
        skipReason: null,
        supersededBy: null,
        deliveries: deliveriesFor(channels, at),
        nextRetryAt: null,
      });
    }
  }
  if (spec.leak) {
    const at = iso(nextCronSlot(FIXTURE_NOW - spec.leak.hoursAgo * HOUR_MS));
    alerts.push({
      id: `alr_${spec.seed}_leak`,
      createdAt: Date.parse(at) > FIXTURE_NOW ? hoursAgo(1) : at,
      kind: "attention",
      thresholdDays: null,
      status: "sent",
      skipReason: null,
      supersededBy: null,
      deliveries: deliveriesFor(channels, at),
      nextRetryAt: null,
    });
  }
  alerts.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  (spec.alertOverrides ?? []).forEach((override, index) => {
    if (alerts[index]) alerts[index] = { ...alerts[index], ...override };
  });
  return alerts;
}

export function buildCredential(spec: CredentialSpec): CredentialDetail {
  const id = spec.id ?? credentialId(spec.seed);
  const cert = isCertificate(spec.type);
  const managed = MANAGED_CERT_TYPES.has(spec.type);
  const uploaded = UPLOADED_CERT_TYPES.has(spec.type);
  const cloudflareId = cert ? uuid(spec.seed) : hexId(spec.seed);
  const expiresAt = spec.days === null ? null : iso(expiryFromDays(spec.days));
  const removedAt = spec.removedDaysAgo !== undefined ? iso(FIXTURE_NOW - spec.removedDaysAgo * DAY_MS) : null;
  const leakReportedAt = spec.leak ? hoursAgo(spec.leak.hoursAgo) : null;
  const token = spec.type === "account_token" || spec.type === "user_token";
  const validityDays = managed ? (spec.validityDays ?? 90) : null;
  const packStatus = managed ? (spec.packStatus ?? "active") : null;
  const certState = uploaded ? (spec.certState ?? "active") : null;

  const { status, reason } = deriveStatus(
    {
      type: spec.type,
      expiresAt,
      removedAt,
      tokenStatus: token ? (spec.disabled ? "disabled" : spec.days !== null && spec.days < 0 ? "expired" : "active") : null,
      enabled: spec.type === "service_token" ? !(spec.disabled || spec.leak) : null,
      leakReportedAt,
      packStatus,
      validationErrors: spec.validationErrors,
      validityDays,
      certState,
      coveredUntil: spec.coveredBy?.expiresAt ?? null,
    },
    DEFAULT_THRESHOLDS,
    FIXTURE_NOW,
  );

  const thresholds = effectiveThresholds(spec.type, DEFAULT_THRESHOLDS, validityDays);
  const left = daysLeft(expiresAt, FIXTURE_NOW);
  const nextThreshold = left !== null && left >= 0 ? thresholds.find((t) => t < left) : undefined;
  const hosts = spec.hosts ?? (spec.zone && (managed || spec.type === "custom_certificate" || spec.type === "origin_certificate") ? [spec.zone, `www.${spec.zone}`] : []);
  const ca = (["lets_encrypt", "google", "lets_encrypt", "ssl_com"] as const)[spec.seed % 4];
  const tokenPrefix = spec.type === "account_token" ? "cfat" : "cfut";
  const tokenSuffix = hexId(spec.seed + 1, 4);
  const clientId = `${hexId(spec.seed + 2)}.access`;
  const usage =
    token && spec.removedDaysAgo === undefined ? fixtureUsage(spec.seed, spec.lastUsedHoursAgo, spec.accountId ?? spec.scope.id) : null;

  const identifier = uploaded
    ? [spec.certKind, hosts.length ? `${hosts.length} ${hosts.length === 1 ? "host" : "hosts"}` : null, !hosts.length ? spec.issuer : null].filter(Boolean).join(" · ")
    : spec.type === "custom_hostname_certificate"
      ? `Custom hostname · ${CA_LABEL[ca]}`
      : cert
    ? `${hosts.length} ${hosts.length === 1 ? "host" : "hosts"} · ${ca === "lets_encrypt" ? "Let's Encrypt" : ca === "google" ? "Google Trust Services" : "SSL.com"}`
    : spec.type === "service_token"
      ? clientId
      : `${tokenPrefix}_…${tokenSuffix}`;

  const alerts = spec.muted || spec.disabled ? [] : generateAlerts(spec, expiresAt, thresholds);
  const muteActive = spec.muted ?? null;

  const row: CredentialRow = {
    id,
    type: spec.type,
    name: spec.name,
    identifier,
    scope: spec.scope,
    zoneName: cert ? (spec.zone ?? null) : null,
    expiresAt,
    lastUsedAt:
      cert || spec.lastUsedHoursAgo === null || spec.lastUsedHoursAgo === undefined
        ? null
        : hoursAgo(spec.lastUsedHoursAgo),
    lastUsedApplicable: !cert,
    status,
    statusReason: reason === COVERED_REASON && spec.coveredBy ? `Covered by ${spec.coveredBy.hosts.join(", ")}` : reason,
    muted: Boolean(muteActive),
    notRefreshed: Boolean(spec.notRefreshed),
    lastSeenAt: spec.notRefreshed ? hoursAgo(spec.notRefreshed.hoursAgo) : hoursAgo(1),
    isScannerToken: Boolean(spec.scanner),
    owner: spec.type === "user_token" ? (spec.scope.label ?? null) : spec.type === "account_token" ? (spec.owner ?? null) : null,
    cloudflareId,
    searchText: [spec.name, identifier, cloudflareId, clientId, spec.zone, ...hosts, spec.scope.label, spec.owner]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
    cloudflareUrl: cloudflareUrl(spec.type, spec.accountId ?? accountId(1), spec.zone),
    createdAt: iso(FIXTURE_NOW - (spec.createdDaysAgo ?? 300) * DAY_MS),
    modifiedAt: token ? iso(FIXTURE_NOW - Math.min(spec.createdDaysAgo ?? 300, 20 + (spec.seed % 40)) * DAY_MS) : null,
    permissions: token ? { names: (spec.permissions ?? DEFAULT_PERMISSIONS).slice(0, 2), total: (spec.permissions ?? DEFAULT_PERMISSIONS).length } : null,
    usage: usage?.summary ?? null,
  };

  return {
    ...row,
    cloudflareState: token
      ? spec.disabled
        ? "disabled"
        : spec.days !== null && spec.days < 0
          ? "expired"
          : "active"
      : spec.type === "service_token"
        ? spec.disabled || spec.leak
          ? "disabled"
          : "enabled"
        : (packStatus ?? certState),
    removedAt,
    removedReason: removedAt ? (spec.sourceRemoved ? "source_removed" : "not_found") : null,
    mute: muteActive,
    effectiveThresholds: thresholds,
    renewalWindowDays: managed ? renewalWindowDays(validityDays) : null,
    nextAlert:
      nextThreshold !== undefined && expiresAt && !muteActive && status !== "disabled"
        ? { thresholdDays: nextThreshold, at: iso(nextCronSlot(Date.parse(expiresAt) - (nextThreshold + 1) * DAY_MS + 1)) }
        : null,
    expiryAlertSentAt: alerts.find((a) => a.kind === "expired")?.createdAt ?? null,
    notRefreshedReason: spec.notRefreshed
      ? { sourceLabel: spec.notRefreshed.sourceLabel, error: spec.notRefreshed.error, at: hoursAgo(spec.notRefreshed.hoursAgo) }
      : null,
    token: token
      ? {
          prefix: tokenPrefix,
          suffix: tokenSuffix,
          permissions: spec.permissions ?? DEFAULT_PERMISSIONS,
          ipRanges: spec.ipRanges ?? 0,
          notBefore: null,
        }
      : undefined,
    serviceToken:
      spec.type === "service_token"
        ? {
            clientId,
            duration: spec.duration ?? (spec.days === null ? "forever" : "8760h"),
            tags: spec.tags ?? {},
            leak: spec.leak
              ? { reportedAt: hoursAgo(spec.leak.hoursAgo), reporter: spec.leak.reporter, url: spec.leak.url }
              : null,
          }
        : undefined,
    uploadedCertificate: uploaded
      ? {
          hosts,
          commonName: hosts[0] ?? spec.name,
          issuer: spec.issuer ?? null,
          serialNumber: hexId(spec.seed + 5, 20),
          signature: spec.seed % 2 ? "ECDSAWithSHA256" : "SHA256WithRSA",
          state: certState,
          kind: spec.certKind ?? null,
          ca: spec.type === "access_certificate" || spec.type === "gateway_certificate" ? true : spec.type === "mtls_certificate" ? spec.seed % 2 === 0 : null,
          inUse: spec.type === "gateway_certificate" ? spec.certState === "active" : null,
          validityDays: spec.issuedFor ?? null,
          fingerprint: null,
        }
      : undefined,
    certificate: managed
      ? {
          hosts,
          validityDays: spec.validityDays ?? 90,
          certificateAuthority: ca,
          validationMethod: "txt",
          packStatus: spec.packStatus ?? "active",
          validationErrors: spec.validationErrors ?? [],
          // A pack that was never issued has no certificates.
          certificates: expiresAt
            ? [
                { id: hexId(spec.seed + 3), signature: "ECDSAWithSHA256", expiresAt, status: "active" },
                { id: hexId(spec.seed + 4), signature: "SHA256WithRSA", expiresAt, status: "active" },
              ]
            : [],
          ...(spec.coveredBy ? { coveredBy: spec.coveredBy } : {}),
        }
      : undefined,
    alerts: alerts.slice(0, 20),
    alertsTotal: alerts.length,
    ...(token
      ? {
          usageDetail: usage?.detail ?? {
            available: false,
            reason: "Add Account Settings Read to this account's scanning token to see who uses this token, from where, and how often.",
            window: null,
            requests: 0,
            errors: 0,
            hourly: [],
            ips: [],
            clients: [],
            recent: [],
          },
        }
      : {}),
  };
}

export function uuid(seed: number): string {
  const h = hexId(seed + 9, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function toRow(detail: CredentialDetail): CredentialRow {
  const {
    cloudflareState: _a,
    usageDetail: _b,
    removedAt: _c,
    removedReason: _o,
    mute: _d,
    effectiveThresholds: _e,
    renewalWindowDays: _f,
    nextAlert: _g,
    expiryAlertSentAt: _h,
    notRefreshedReason: _i,
    token: _j,
    serviceToken: _k,
    certificate: _l,
    alerts: _m,
    alertsTotal: _n,
    ...row
  } = detail;
  return row;
}
