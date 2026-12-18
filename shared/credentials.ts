// Credential status and alert-threshold rules from docs/ux/ux-spec.md section 4.2.
// Pure functions, shared by the dashboard, the fixtures, and (from phase 3) the Worker.

export type CredentialType =
  | "account_token"
  | "user_token"
  | "service_token"
  | "certificate" // universal and advanced certificate packs (Cloudflare renews them)
  | "custom_hostname_certificate" // SSL for SaaS (Cloudflare renews them)
  | "custom_certificate" // uploaded edge certificates
  | "origin_certificate" // Origin CA
  | "aop_certificate" // Authenticated Origin Pulls (zone and per-hostname)
  | "client_certificate" // API Shield mTLS client certificates
  | "mtls_certificate" // account mTLS certificates (Workers mTLS bindings, AOP)
  | "access_certificate" // Access mTLS root CAs
  | "gateway_certificate"; // Gateway TLS inspection CAs

/** Certificates Cloudflare renews on its own: thresholds only apply inside the renewal window (spec 4.2). */
export const MANAGED_CERT_TYPES: ReadonlySet<CredentialType> = new Set(["certificate", "custom_hostname_certificate"]);
/** Certificates someone uploads or issues and has to replace before they expire (decision 41). */
export const UPLOADED_CERT_TYPES: ReadonlySet<CredentialType> = new Set([
  "custom_certificate",
  "origin_certificate",
  "aop_certificate",
  "client_certificate",
  "mtls_certificate",
  "access_certificate",
  "gateway_certificate",
]);
export const isCertificate = (type: CredentialType) => MANAGED_CERT_TYPES.has(type) || UPLOADED_CERT_TYPES.has(type);
export const isApiToken = (type: CredentialType) => type === "account_token" || type === "user_token";

/** A certificate host covers a hostname when it's the same name, or a wildcard one label above it (`*.example.com`). */
export function coversHost(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase();
  const h = host.toLowerCase();
  if (p === h) return true;
  if (!p.startsWith("*.")) return false;
  const suffix = p.slice(1);
  return h.endsWith(suffix) && h.length > suffix.length && !h.slice(0, -suffix.length).includes(".");
}
export type CredentialStatus =
  | "attention"
  | "expired"
  | "expiring"
  | "renewing"
  | "ok"
  | "no_expiry"
  | "disabled"
  | "removed";

/**
 * Alert threshold groups (decision 46): one per credential type page, with custom certificates split from the
 * Cloudflare-managed edge certificates and Access mTLS root CAs split from the other mTLS certificates.
 */
export const THRESHOLD_GROUPS = [
  { key: "apiTokens", label: "API tokens (account and user)", types: ["account_token", "user_token"] },
  { key: "serviceTokens", label: "Access service tokens", types: ["service_token"] },
  { key: "certificates", label: "Edge certificates (Cloudflare-managed)", types: ["certificate", "custom_hostname_certificate"] },
  { key: "customCertificates", label: "Custom certificates", types: ["custom_certificate"] },
  { key: "originCertificates", label: "Origin certificates", types: ["origin_certificate", "aop_certificate"] },
  { key: "mtlsCertificates", label: "Client and mTLS certificates", types: ["client_certificate", "mtls_certificate"] },
  { key: "accessCertificates", label: "Access mTLS root CAs", types: ["access_certificate"] },
  { key: "gatewayCertificates", label: "Gateway certificates", types: ["gateway_certificate"] },
] as const satisfies readonly { key: string; label: string; types: readonly CredentialType[] }[];

export type ThresholdKey = (typeof THRESHOLD_GROUPS)[number]["key"];
export type Thresholds = Record<ThresholdKey, number[]>;

export const THRESHOLD_OPTIONS = [90, 60, 30, 14, 7, 3, 1] as const;
export const DEFAULT_THRESHOLDS: Thresholds = {
  apiTokens: [30, 14, 7, 1],
  serviceTokens: [30, 14, 7, 1],
  certificates: [14, 7, 1],
  customCertificates: [30, 14, 7, 1],
  originCertificates: [30, 14, 7, 1],
  mtlsCertificates: [30, 14, 7, 1],
  // Replacing a root CA means reissuing client certificates or redeploying to every device, so alert earlier.
  accessCertificates: [90, 60, 30, 14, 7, 1],
  gatewayCertificates: [90, 60, 30, 14, 7, 1],
};

/** The threshold group a credential type belongs to. Every type is in exactly one group. */
export function thresholdKeyFor(type: CredentialType): ThresholdKey {
  const group = THRESHOLD_GROUPS.find((g) => g.types.some((t) => t === type));
  if (!group) throw new Error(`No threshold group lists ${type}`);
  return group.key;
}

/**
 * Stored settings to the current shape. Settings from decision 41 had one `uploadedCertificates` list; it carries
 * over to custom, origin, and client/mTLS certificates. Root CA groups start from their own defaults.
 */
export function normalizeThresholds(stored: Partial<Thresholds> & { uploadedCertificates?: number[] }): Thresholds {
  const legacy = stored.uploadedCertificates;
  const result: Thresholds = {
    ...DEFAULT_THRESHOLDS,
    ...(legacy ? { customCertificates: legacy, originCertificates: legacy, mtlsCertificates: legacy } : {}),
  };
  for (const g of THRESHOLD_GROUPS) {
    const value = stored[g.key];
    if (Array.isArray(value)) result[g.key] = value;
  }
  return result;
}

export const DAY_MS = 86_400_000;

export const HOUR_MS = 3_600_000;
export const SCAN_CRON = "0 */6 * * *";

/** The scheduled scan (every 6 hours, UTC) at or after `ms`. */
export function nextCronSlot(ms: number): number {
  const slot = 6 * HOUR_MS;
  return Math.ceil(ms / slot) * slot;
}

export function daysLeft(expiresAt: string | null, now: number): number | null {
  if (!expiresAt) return null;
  return Math.floor((Date.parse(expiresAt) - now) / DAY_MS);
}

/** When Cloudflare starts trying to renew a certificate, in days before expiry. */
export function renewalWindowDays(validityDays: number | null | undefined): number {
  if (validityDays === 14) return 3;
  if (validityDays === 30) return 7;
  return 30;
}

/** Thresholds that apply to one credential, largest first. Certificates always include 1 day. */
export function effectiveThresholds(
  type: CredentialType,
  thresholds: Thresholds,
  validityDays?: number | null,
): number[] {
  const key = thresholdKeyFor(type);
  let values = thresholds[key] ?? DEFAULT_THRESHOLDS[key];
  if (MANAGED_CERT_TYPES.has(type)) {
    const window = renewalWindowDays(validityDays);
    values = [...values.filter((t) => t < window), 1];
  }
  return [...new Set(values)].sort((a, b) => b - a);
}

export interface StatusInput {
  type: CredentialType;
  expiresAt: string | null;
  removedAt?: string | null;
  /** API token status: active, disabled, expired */
  tokenStatus?: string | null;
  /** Service token `enabled` */
  enabled?: boolean | null;
  leakReportedAt?: string | null;
  packStatus?: string | null;
  validationErrors?: string[];
  validityDays?: number | null;
  /** Uploaded and issued certificates: Cloudflare's status, such as active, expired, or revoked. */
  certState?: string | null;
  /** Decision 64: when the certificate covering a timed-out pack's hostnames expires. */
  coveredUntil?: string | null;
}

export interface StatusResult {
  status: CredentialStatus;
  reason: string | null;
}

const RENEWING_PACK_STATUSES = new Set([
  "initializing",
  "pending_validation",
  "pending_issuance",
  "pending_deployment",
  "holding_deployment",
]);

const DISABLED_CERT_STATES = new Set(["revoked", "pending_revocation", "inactive", "deactivated", "disabled"]);

/** Decision 64: a timed-out pack's hostnames are served by another certificate that's still valid. */
export const isCovered = (input: Pick<StatusInput, "packStatus" | "coveredUntil">, now: number): boolean =>
  Boolean(input.packStatus?.endsWith("_timed_out") && input.coveredUntil && Date.parse(input.coveredUntil) > now);

export const COVERED_REASON = "Covered by another certificate";

const humanize = (value: string) => {
  const text = value.replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export function deriveStatus(input: StatusInput, thresholds: Thresholds, now: number): StatusResult {
  const left = daysLeft(input.expiresAt, now);
  const effective = effectiveThresholds(input.type, thresholds, input.validityDays);
  const largest = effective[0] ?? 0;
  const cert = MANAGED_CERT_TYPES.has(input.type);
  const pack = input.packStatus ?? "";

  if (input.removedAt) return { status: "removed", reason: null };

  if (input.type === "service_token" && input.leakReportedAt) {
    return { status: "attention", reason: "Leak reported" };
  }
  if (cert && pack.endsWith("_timed_out")) {
    // Visitors get the covering certificate, so a pack nobody needs doesn't stay under Needs action (decision 64).
    if (isCovered(input, now)) return { status: "ok", reason: COVERED_REASON };
    return { status: "attention", reason: humanize(pack) };
  }
  if (cert && (input.validationErrors?.length ?? 0) > 0 && left !== null && left <= largest) {
    return { status: "attention", reason: "Renewal failing" };
  }

  const state = input.certState ?? "";
  if (
    input.tokenStatus === "disabled" ||
    input.enabled === false ||
    pack === "inactive" ||
    pack === "deactivating" ||
    DISABLED_CERT_STATES.has(state)
  ) {
    return { status: "disabled", reason: "Disabled in Cloudflare" };
  }

  const pastExpiry = input.expiresAt ? Date.parse(input.expiresAt) <= now : false;
  if (pastExpiry || input.tokenStatus === "expired" || pack === "expired" || state === "expired") {
    return { status: "expired", reason: null };
  }

  if (left !== null && left <= largest) return { status: "expiring", reason: null };

  if (cert && ((left !== null && left <= renewalWindowDays(input.validityDays)) || RENEWING_PACK_STATUSES.has(pack))) {
    return { status: "renewing", reason: null };
  }

  if (input.expiresAt === null) return { status: "no_expiry", reason: null };
  return { status: "ok", reason: null };
}

const URGENCY_GROUP: Record<CredentialStatus, number> = {
  attention: 0,
  expired: 1,
  expiring: 2,
  renewing: 3,
  ok: 3,
  no_expiry: 4,
  disabled: 5,
  removed: 6,
};

export interface SortableCredential {
  status: CredentialStatus;
  expiresAt: string | null;
  name: string | null;
}

/** Default "urgency" order (spec 4.2). */
export function compareUrgency(a: SortableCredential, b: SortableCredential): number {
  const group = URGENCY_GROUP[a.status] - URGENCY_GROUP[b.status];
  if (group !== 0) return group;
  const ta = a.expiresAt ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY;
  const tb = b.expiresAt ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY;
  if (a.status === "expired" && ta !== tb) return tb - ta;
  if (["attention", "expiring", "renewing", "ok"].includes(a.status) && ta !== tb) return ta - tb;
  return (a.name ?? "").localeCompare(b.name ?? "");
}

export const NEEDS_ACTION: ReadonlySet<CredentialStatus> = new Set(["attention", "expired", "expiring"]);
