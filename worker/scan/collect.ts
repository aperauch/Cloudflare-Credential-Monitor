// Reads one source's credentials from the Cloudflare API and normalizes them (spec 4.1, 4.2 "Scan results").
import type { CoveringCertificate, ManagedOAuthAppSettings } from "../../shared/api.ts";
import { coversHost, type CredentialType } from "../../shared/credentials.ts";
import { CA_LABEL, TYPE_PAGES } from "../../shared/labels.ts";
import { isRecord, type SourceConfig } from "../lib.ts";
import { sourceToken } from "../sources.ts";
import { TOKEN_MESSAGES, extraAccess, type TokenPolicy } from "../user-tokens.ts";
import { CloudflareApiError, CloudflareClient, errorHint, mapLimit, missingSecretHint } from "./cloudflare.ts";

export type ResourceType =
  | "account_tokens"
  | "service_tokens"
  | "certificates"
  | "user_tokens"
  | "custom_certificates"
  | "custom_hostnames"
  | "origin_certificates"
  | "aop_certificates"
  | "client_certificates"
  | "mtls_certificates"
  | "access_certificates"
  | "gateway_certificates";

export const RESOURCE_LABEL: Record<ResourceType, string> = {
  account_tokens: "Account API tokens",
  service_tokens: "Access service tokens",
  certificates: "Edge certificates",
  user_tokens: "User API tokens",
  custom_certificates: "Custom certificates",
  custom_hostnames: "Custom hostname certificates",
  origin_certificates: "Origin CA certificates",
  aop_certificates: "Authenticated Origin Pulls certificates",
  client_certificates: "Client certificates",
  mtls_certificates: "mTLS certificates",
  access_certificates: "Access mTLS certificates",
  gateway_certificates: "Gateway certificates",
};

export const RESOURCE_PERMISSION: Record<ResourceType, string> = {
  account_tokens: "Account API Tokens Read",
  service_tokens: "Access: Service Tokens Read",
  certificates: "Zone Read and SSL and Certificates Read",
  user_tokens: "API Tokens Read",
  custom_certificates: "SSL and Certificates Read",
  custom_hostnames: "SSL and Certificates Read",
  origin_certificates: "SSL and Certificates Read",
  aop_certificates: "SSL and Certificates Read",
  client_certificates: "SSL and Certificates Read",
  mtls_certificates: "Account: SSL and Certificates Read",
  access_certificates: "Access: Mutual TLS Certificates Read",
  gateway_certificates: "Zero Trust Read",
};

export const CREDENTIAL_TYPE: Record<ResourceType, CredentialType> = {
  account_tokens: "account_token",
  service_tokens: "service_token",
  certificates: "certificate",
  user_tokens: "user_token",
  custom_certificates: "custom_certificate",
  custom_hostnames: "custom_hostname_certificate",
  origin_certificates: "origin_certificate",
  aop_certificates: "aop_certificate",
  client_certificates: "client_certificate",
  mtls_certificates: "mtls_certificate",
  access_certificates: "access_certificate",
  gateway_certificates: "gateway_certificate",
};

/** Resources a type page's scan reads (decision 45); null means every resource. */
export function resourcesForScope(scope: string | null): ReadonlySet<ResourceType> | null {
  if (scope === null) return null;
  const page = TYPE_PAGES.find((p) => p.slug === scope);
  if (!page) return null;
  return new Set((Object.keys(CREDENTIAL_TYPE) as ResourceType[]).filter((r) => page.types.includes(CREDENTIAL_TYPE[r])));
}

/** Whether a source has anything to read in a scoped scan. */
export function sourceInScope(source: SourceConfig, resources: ReadonlySet<ResourceType> | null): boolean {
  if (!resources) return true;
  return source.kind === "user" ? resources.has("user_tokens") : [...resources].some((r) => r !== "user_tokens");
}

/** Added after phase 4 (decision 41): a missing permission only hides these types, it doesn't fail the source. */
export const OPTIONAL_RESOURCES: ReadonlySet<ResourceType> = new Set([
  "custom_certificates",
  "custom_hostnames",
  "origin_certificates",
  "aop_certificates",
  "client_certificates",
  "mtls_certificates",
  "access_certificates",
  "gateway_certificates",
]);

export interface NormalizedCredential {
  type: CredentialType;
  cloudflareId: string;
  scopeKind: "account" | "user";
  scopeId: string;
  scopeLabel: string | null;
  accountId: string | null;
  zoneId: string | null;
  zoneName: string | null;
  name: string | null;
  identifier: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string | null;
  cloudflareState: string | null;
  owner: string | null;
  details: Record<string, unknown>;
  searchText: string;
}

export interface ScanErrorRecord {
  sourceId: string;
  sourceLabel: string;
  scope: string;
  resource: string;
  httpStatus: number | null;
  message: string;
  hint: string;
  secretName: string;
}

export interface ResourceResult {
  scopeId: string;
  scopeLabel: string;
  type: ResourceType;
  ok: boolean;
  count: number | null;
  error: string | null;
  httpStatus: number | null;
  /** Certificates: zones whose packs were read, and zones that failed. */
  zonesOk?: string[];
  zonesFailed?: { id: string; name: string; error: string }[];
  zonesTotal?: number;
  credentials: NormalizedCredential[];
  /** Optional resources don't change the source status (decision 41). */
  optional?: boolean;
}

export interface SourceScan {
  source: SourceConfig;
  label: string;
  status: "ok" | "partial" | "failing" | "missing_secret";
  token: { id: string; status: string; expiresAt: string | null } | null;
  userEmail: string | null;
  scope: { kind: "account" | "user"; id: string; label: string };
  resources: ResourceResult[];
  /** Account members (emails), or null when Account Settings Read is missing. */
  members: string[] | null;
  /**
   * Access applications with managed OAuth (decision 61), read on full scans. Null: the token can't read Access
   * applications (403). Absent: not read in this scan, so the stored list stays.
   */
  oauthApps?: ManagedOAuthAppSettings[] | null;
  errors: ScanErrorRecord[];
  error: { message: string; httpStatus: number | null; hint: string } | null;
}

// ---------------------------------------------------------------- Cloudflare API shapes (fields used)

interface ApiToken {
  id: string;
  name?: string;
  status?: string;
  issued_on?: string;
  modified_on?: string;
  expires_on?: string | null;
  not_before?: string | null;
  last_used_on?: string | null;
  token_prefix?: string | null;
  token_suffix?: string | null;
  creator_email_at_creation?: string | null;
  policies?: TokenPolicy[];
  condition?: { request_ip?: { in?: string[] } };
}

interface ServiceToken {
  id: string;
  name?: string;
  client_id?: string;
  created_at?: string;
  expires_at?: string | null;
  duration?: string;
  enabled?: boolean;
  last_seen_at?: string | null;
  tags?: Record<string, string> | string[] | null;
  leak_reported_at?: string | null;
  leak_reporter?: string | null;
  leak_report_url?: string | null;
}

interface CertificatePack {
  id: string;
  type?: string;
  hosts?: string[];
  status?: string;
  validity_days?: number;
  certificate_authority?: string;
  validation_method?: string;
  primary_certificate?: string;
  validation_errors?: { message?: string }[];
  certificates?: { id: string; signature?: string; expires_on?: string; uploaded_on?: string; status?: string }[];
}

// backup_issued packs are Cloudflare's standby universal certificates; they aren't served.
const SKIPPED_PACK_STATUSES = new Set(["deleted", "pending_deletion", "pending_cleanup", "backup_issued"]);
const MONITORED_PACK_TYPES = new Set(["advanced", "universal"]);

const iso = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

const search = (...parts: (string | null | undefined)[]) =>
  parts
    .filter((p): p is string => Boolean(p))
    .join(" ")
    .toLowerCase();

function tokenRecord(t: ApiToken, type: "account_token" | "user_token", scope: SourceScan["scope"], owner: string | null): NormalizedCredential {
  const prefix = t.token_prefix ?? null;
  const suffix = t.token_suffix ?? null;
  const permissions = [...new Set((t.policies ?? []).flatMap((p) => (p.permission_groups ?? []).map((g) => g.name ?? "")).filter(Boolean))];
  const identifier = prefix && suffix ? `${prefix.replace(/_$/, "")}_…${suffix}` : null;
  return {
    type,
    cloudflareId: t.id,
    scopeKind: scope.kind,
    scopeId: scope.id,
    scopeLabel: scope.label,
    accountId: scope.kind === "account" ? scope.id : null,
    zoneId: null,
    zoneName: null,
    name: t.name ?? null,
    identifier,
    expiresAt: iso(t.expires_on),
    lastUsedAt: iso(t.last_used_on),
    createdAt: iso(t.issued_on),
    cloudflareState: t.status ?? null,
    owner,
    details: {
      token: {
        prefix,
        suffix,
        permissions,
        ipRanges: t.condition?.request_ip?.in?.length ?? 0,
        notBefore: iso(t.not_before),
        modifiedAt: iso(t.modified_on),
      },
    },
    searchText: search(t.name, identifier, t.id, owner, scope.label),
  };
}

function serviceTokenRecord(t: ServiceToken, scope: SourceScan["scope"]): NormalizedCredential {
  const tags = Array.isArray(t.tags) ? Object.fromEntries(t.tags.map((tag) => [tag, ""])) : (t.tags ?? {});
  const leak = t.leak_reported_at
    ? { reportedAt: iso(t.leak_reported_at), reporter: t.leak_reporter ?? "unknown", url: t.leak_report_url ?? null }
    : null;
  const forever = t.duration === "forever";
  return {
    type: "service_token",
    cloudflareId: t.id,
    scopeKind: "account",
    scopeId: scope.id,
    scopeLabel: scope.label,
    accountId: scope.id,
    zoneId: null,
    zoneName: null,
    name: t.name ?? null,
    identifier: t.client_id ?? null,
    expiresAt: forever ? null : iso(t.expires_at),
    lastUsedAt: iso(t.last_seen_at),
    createdAt: iso(t.created_at),
    cloudflareState: t.enabled === false ? "disabled" : "enabled",
    owner: null,
    details: {
      serviceToken: {
        clientId: t.client_id ?? "",
        duration: t.duration ?? "",
        tags,
        enabled: t.enabled !== false,
        leak,
      },
    },
    searchText: search(t.name, t.client_id, t.id, scope.label),
  };
}

/**
 * Decision 64: for a pack whose validation timed out, the active pack in the same zone that covers every one of its
 * hostnames with a certificate that's still valid (the one valid longest). Visitors get that certificate instead, so
 * the timed-out pack doesn't need action until it expires.
 */
function coveringPack(pack: CertificatePack, packs: CertificatePack[], now = Date.now()): CoveringCertificate | null {
  const hosts = pack.hosts ?? [];
  if (!(pack.status ?? "").endsWith("_timed_out") || hosts.length === 0) return null;
  let best: CoveringCertificate | null = null;
  for (const other of packs) {
    if (other.id === pack.id || other.status !== "active" || !MONITORED_PACK_TYPES.has(other.type ?? "")) continue;
    const until = (other.certificates ?? [])
      .filter((c) => (c.status ?? "active") === "active")
      .map((c) => iso(c.expires_on))
      .filter((e): e is string => e !== null)
      .sort()[0];
    if (!until || Date.parse(until) <= now) continue;
    const matched = hosts.map((h) => (other.hosts ?? []).find((p) => coversHost(p, h)));
    if (matched.some((m) => m === undefined)) continue;
    if (!best || until > best.expiresAt) {
      best = { packId: other.id, packType: other.type ?? "advanced", hosts: [...new Set(matched.filter((m): m is string => m !== undefined))], expiresAt: until };
    }
  }
  return best;
}

function certificateRecord(
  pack: CertificatePack,
  zone: { id: string; name: string },
  scope: SourceScan["scope"],
  coveredBy: CoveringCertificate | null = null,
): NormalizedCredential {
  const certificates = (pack.certificates ?? []).map((c) => ({
    id: c.id,
    signature: c.signature ?? null,
    expiresAt: iso(c.expires_on),
    status: c.status ?? "unknown",
  }));
  const expiries = certificates.map((c) => c.expiresAt).filter((e): e is string => Boolean(e)).sort();
  const primary = (pack.certificates ?? []).find((c) => c.id === pack.primary_certificate) ?? pack.certificates?.[0];
  const hosts = pack.hosts ?? [];
  const ca = pack.certificate_authority ?? null;
  const validity = pack.validity_days !== undefined && [14, 30, 90, 365].includes(pack.validity_days) ? pack.validity_days : null;
  return {
    type: "certificate",
    cloudflareId: pack.id,
    scopeKind: "account",
    scopeId: scope.id,
    scopeLabel: scope.label,
    accountId: scope.id,
    zoneId: zone.id,
    zoneName: zone.name,
    name: hosts[0] ?? zone.name,
    identifier: `${pack.type === "universal" ? "Universal" : "Advanced"} · ${hosts.length} ${hosts.length === 1 ? "host" : "hosts"}${ca && CA_LABEL[ca] ? ` · ${CA_LABEL[ca]}` : ""}`,
    expiresAt: expiries[0] ?? null,
    lastUsedAt: null,
    createdAt: iso(primary?.uploaded_on),
    cloudflareState: pack.status ?? null,
    owner: null,
    details: {
      certificate: {
        packType: pack.type ?? "advanced",
        hosts,
        validityDays: validity,
        certificateAuthority: ca,
        validationMethod: pack.validation_method ?? null,
        packStatus: pack.status ?? "unknown",
        validationErrors: (pack.validation_errors ?? []).map((e) => e.message ?? "").filter(Boolean),
        certificates,
        ...(coveredBy ? { coveredBy } : {}),
      },
    },
    searchText: search(hosts.join(" "), zone.name, pack.id, scope.label),
  };
}

// ---------------------------------------------------------------- uploaded and issued certificates (decision 41)

/** Origin CA dates look like "2041-01-26 15:22:00 +0000 UTC". */
function looseIso(value: string | null | undefined): string | null {
  if (!value) return null;
  return iso(value) ?? iso(value.replace(" +0000 UTC", "Z").replace(" ", "T"));
}

interface UploadedFields {
  type: CredentialType;
  id: string;
  name: string;
  hosts?: string[];
  commonName?: string | null;
  issuer?: string | null;
  serialNumber?: string | null;
  signature?: string | null;
  state?: string | null;
  kind?: string | null;
  ca?: boolean | null;
  inUse?: boolean | null;
  validityDays?: number | null;
  fingerprint?: string | null;
  expiresAt: string | null;
  createdAt: string | null;
}

function uploadedRecord(f: UploadedFields, scope: SourceScan["scope"], zone: { id: string; name: string } | null): NormalizedCredential {
  const hosts = f.hosts ?? [];
  const parts = [f.kind, hosts.length ? `${hosts.length} ${hosts.length === 1 ? "host" : "hosts"}` : null, f.issuer && !hosts.length ? f.issuer : null];
  return {
    type: f.type,
    cloudflareId: f.id,
    scopeKind: "account",
    scopeId: scope.id,
    scopeLabel: scope.label,
    accountId: scope.id,
    zoneId: zone?.id ?? null,
    zoneName: zone?.name ?? null,
    name: f.name,
    identifier: parts.filter(Boolean).join(" · ") || null,
    expiresAt: f.expiresAt,
    lastUsedAt: null,
    createdAt: f.createdAt,
    cloudflareState: f.state ?? null,
    owner: null,
    details: {
      uploadedCertificate: {
        hosts,
        commonName: f.commonName ?? null,
        issuer: f.issuer ?? null,
        serialNumber: f.serialNumber ?? null,
        signature: f.signature ?? null,
        state: f.state ?? null,
        kind: f.kind ?? null,
        ca: f.ca ?? null,
        inUse: f.inUse ?? null,
        validityDays: f.validityDays ?? null,
        fingerprint: f.fingerprint ?? null,
      },
    },
    searchText: search(f.name, hosts.join(" "), f.commonName, f.issuer, f.id, f.serialNumber, zone?.name, scope.label),
  };
}

type Raw = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
/** An object field, or an empty object when it's missing or isn't one. */
const obj = (v: unknown): Raw => (isRecord(v) ? v : {});
/** The objects in an array field. */
const objects = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter(isRecord) : []);
/** "sni" → "Sni bundle" */
const bundleKind = (method: string | null) => (method ? `${method.charAt(0).toUpperCase()}${method.slice(1)} bundle` : null);
/** "CN=DigiCert Global Root CA,OU=..." → "DigiCert Global Root CA" */
const commonNameOf = (dn: string | null) => (dn ? (/CN=([^,]+)/.exec(dn)?.[1] ?? dn) : null);

interface ZoneResource {
  type: ResourceType;
  paths: (zoneId: string) => string[];
  map: (item: Raw, zone: { id: string; name: string }, scope: SourceScan["scope"]) => NormalizedCredential | null;
}

const ZONE_RESOURCES: ZoneResource[] = [
  {
    type: "custom_certificates",
    paths: (z) => [`/zones/${z}/custom_certificates`],
    map: (c, zone, scope) =>
      uploadedRecord(
        {
          type: "custom_certificate",
          id: String(c["id"]),
          name: strings(c["hosts"])[0] ?? zone.name,
          hosts: strings(c["hosts"]),
          issuer: str(c["issuer"]),
          signature: str(c["signature"]),
          state: str(c["status"]),
          kind: bundleKind(str(c["bundle_method"])),
          expiresAt: iso(str(c["expires_on"])),
          createdAt: iso(str(c["uploaded_on"])),
        },
        scope,
        zone,
      ),
  },
  {
    type: "custom_hostnames",
    paths: (z) => [`/zones/${z}/custom_hostnames`],
    map: (h, zone, scope) => {
      const ssl = obj(h["ssl"]);
      if (!ssl["id"]) return null;
      const certificates = objects(ssl["certificates"]).map((c) => ({
        id: String(c["id"] ?? ""),
        signature: str(c["signature"]),
        expiresAt: iso(str(c["expires_on"])),
        status: str(c["status"]) ?? "active",
      }));
      const expiries = [...certificates.map((c) => c.expiresAt), iso(str(ssl["expires_on"]))].filter((e): e is string => Boolean(e)).sort();
      const hostname = String(h["hostname"] ?? "");
      const ca = str(ssl["certificate_authority"]);
      return {
        type: "custom_hostname_certificate",
        cloudflareId: String(ssl["id"]),
        scopeKind: "account",
        scopeId: scope.id,
        scopeLabel: scope.label,
        accountId: scope.id,
        zoneId: zone.id,
        zoneName: zone.name,
        name: hostname,
        identifier: `Custom hostname${ca && CA_LABEL[ca] ? ` · ${CA_LABEL[ca]}` : ""}`,
        expiresAt: expiries[0] ?? null,
        lastUsedAt: null,
        createdAt: iso(str(h["created_at"])),
        cloudflareState: str(ssl["status"]),
        owner: null,
        details: {
          certificate: {
            packType: "custom_hostname",
            hosts: [hostname],
            validityDays: null,
            certificateAuthority: ca,
            validationMethod: str(ssl["method"]),
            packStatus: str(ssl["status"]) ?? "unknown",
            validationErrors: objects(ssl["validation_errors"]).map((e) => str(e["message"]) ?? "").filter(Boolean),
            certificates,
          },
        },
        searchText: search(hostname, zone.name, String(ssl["id"]), scope.label),
      };
    },
  },
  {
    type: "origin_certificates",
    paths: (z) => [`/certificates?zone_id=${z}`],
    map: (c, zone, scope) =>
      uploadedRecord(
        {
          type: "origin_certificate",
          id: String(c["id"]),
          name: strings(c["hostnames"])[0] ?? zone.name,
          hosts: strings(c["hostnames"]),
          kind: str(c["request_type"]) === "origin-ecc" ? "ECC" : str(c["request_type"]) === "origin-rsa" ? "RSA" : null,
          validityDays: typeof c["requested_validity"] === "number" ? c["requested_validity"] : null,
          expiresAt: looseIso(str(c["expires_on"])),
          createdAt: null,
        },
        scope,
        zone,
      ),
  },
  {
    type: "aop_certificates",
    paths: (z) => [`/zones/${z}/origin_tls_client_auth`, `/zones/${z}/origin_tls_client_auth/hostnames/certificates`],
    map: (c, zone, scope) => {
      const hostname = str(c["hostname"]);
      return uploadedRecord(
        {
          type: "aop_certificate",
          id: String(c["id"]),
          name: commonNameOf(str(c["issuer"])) ?? `AOP certificate ${String(c["id"]).slice(0, 8)}`,
          issuer: str(c["issuer"]),
          serialNumber: str(c["serial_number"]),
          signature: str(c["signature"]),
          state: str(c["status"]),
          kind: hostname ? `Per-hostname (${hostname})` : "Zone-level",
          hosts: hostname ? [hostname] : [],
          expiresAt: iso(str(c["expires_on"])),
          createdAt: iso(str(c["uploaded_on"])),
        },
        scope,
        zone,
      );
    },
  },
  {
    type: "client_certificates",
    paths: (z) => [`/zones/${z}/client_certificates`],
    map: (c, zone, scope) =>
      uploadedRecord(
        {
          type: "client_certificate",
          id: String(c["id"]),
          name: str(c["common_name"]) ?? String(c["id"]),
          commonName: str(c["common_name"]),
          issuer: str(obj(c["certificate_authority"])["name"]),
          serialNumber: str(c["serial_number"]),
          signature: str(c["signature"]),
          state: str(c["status"]),
          kind: "API Shield",
          validityDays: typeof c["validity_days"] === "number" ? c["validity_days"] : null,
          fingerprint: str(c["fingerprint_sha256"]),
          expiresAt: iso(str(c["expires_on"])),
          createdAt: iso(str(c["issued_on"])),
        },
        scope,
        zone,
      ),
  },
];

interface AccountResource {
  type: ResourceType;
  path: (accountId: string) => string;
  map: (item: Raw, scope: SourceScan["scope"]) => NormalizedCredential | null;
}

const ACCOUNT_RESOURCES: AccountResource[] = [
  {
    type: "mtls_certificates",
    path: (a) => `/accounts/${a}/mtls_certificates`,
    map: (c, scope) =>
      uploadedRecord(
        {
          type: "mtls_certificate",
          id: String(c["id"]),
          name: str(c["name"]) ?? commonNameOf(str(c["issuer"])) ?? String(c["id"]),
          issuer: str(c["issuer"]),
          serialNumber: str(c["serial_number"]),
          signature: str(c["signature"]),
          ca: typeof c["ca"] === "boolean" ? c["ca"] : null,
          kind: c["ca"] ? "CA certificate" : "Leaf certificate",
          expiresAt: iso(str(c["expires_on"])),
          createdAt: iso(str(c["uploaded_on"])),
        },
        scope,
        null,
      ),
  },
  {
    type: "access_certificates",
    path: (a) => `/accounts/${a}/access/certificates`,
    map: (c, scope) =>
      uploadedRecord(
        {
          type: "access_certificate",
          id: String(c["id"]),
          name: str(c["name"]) ?? String(c["id"]),
          hosts: strings(c["associated_hostnames"]),
          fingerprint: str(c["fingerprint"]),
          kind: "Root CA",
          expiresAt: iso(str(c["expires_on"])),
          createdAt: iso(str(c["created_at"])),
        },
        scope,
        null,
      ),
  },
  {
    type: "gateway_certificates",
    path: (a) => `/accounts/${a}/gateway/certificates`,
    map: (c, scope) => {
      const managed = str(c["type"]) === "gateway_managed";
      return uploadedRecord(
        {
          type: "gateway_certificate",
          id: String(c["id"]),
          name: commonNameOf(str(c["issuer_raw"])) ?? (managed ? "Gateway managed CA" : String(c["id"])),
          issuer: str(c["issuer_org"]),
          fingerprint: str(c["fingerprint"]),
          inUse: typeof c["in_use"] === "boolean" ? c["in_use"] : null,
          state: str(c["binding_status"]),
          kind: managed ? "Cloudflare-managed CA" : "Custom CA",
          expiresAt: iso(str(c["expires_on"])),
          createdAt: iso(str(c["created_at"])),
        },
        scope,
        null,
      );
    },
  },
];

// ---------------------------------------------------------------- managed OAuth settings (decision 61)

/** Reading Access applications needs one of these; Zero Trust Read is the one the Gateway certificates already use. */
export const OAUTH_APPS_PERMISSION = "Zero Trust Read";
const OAUTH_APPS_LABEL = "Access applications (managed OAuth)";
const MAX_OAUTH_APPS = 200;
const MAX_REDIRECT_URIS = 20;

/** An Access application's managed OAuth settings, or null when managed OAuth is off. */
function managedOAuthApp(app: Raw): ManagedOAuthAppSettings | null {
  const oauth = app["oauth_configuration"];
  // `enabled` defaults to true when the object is there, and can't be turned off for `end_user` apps.
  if (!isRecord(oauth) || oauth["enabled"] === false) return null;
  const id = str(app["id"]);
  if (!id) return null;
  const grant = obj(oauth["grant"]);
  const registration = obj(oauth["dynamic_client_registration"]);
  const registrationOn = isRecord(oauth["dynamic_client_registration"]) && registration["enabled"] !== false;
  return {
    appId: id,
    name: str(app["name"]) ?? str(app["domain"]) ?? id,
    type: str(app["type"]) ?? "self_hosted",
    domain: str(app["domain"]),
    grantDuration: str(grant["session_duration"]),
    accessTokenLifetime: str(grant["access_token_lifetime"]),
    clientRegistration: registrationOn
      ? {
          anyLocalhost: registration["allow_any_on_localhost"] === true,
          anyLoopback: registration["allow_any_on_loopback"] === true,
          allowedUris: strings(registration["allowed_uris"]).slice(0, MAX_REDIRECT_URIS),
        }
      : null,
    deviceAuthorization: obj(oauth["device_authorization"])["enabled"] === true,
  };
}

// ---------------------------------------------------------------- collection

const asApiError = (error: unknown) =>
  error instanceof CloudflareApiError ? error : new CloudflareApiError(error instanceof Error ? error.message : String(error), null);

export async function collectSource(
  env: Env,
  source: SourceConfig,
  beat: () => Promise<void>,
  only: ReadonlySet<ResourceType> | null = null,
  /** Encrypted dashboard tokens from `storedTokens()` (decision 56). */
  stored?: Map<string, string>,
): Promise<SourceScan> {
  // parseSources() only keeps account sources that have an account ID.
  const configuredLabel = source.label ?? (source.kind === "account" ? source.accountId : undefined) ?? source.secret;
  const scan: SourceScan = {
    source,
    label: configuredLabel,
    status: "ok",
    token: null,
    userEmail: null,
    scope: { kind: source.kind, id: source.accountId ?? source.id, label: configuredLabel },
    resources: [],
    members: null,
    errors: [],
    error: null,
  };
  const token = await sourceToken(env, source, stored);
  if (!token.ok && source.origin === "config") {
    scan.status = "missing_secret";
    scan.error = {
      message: `The Worker secret ${source.secret} isn't set.`,
      httpStatus: null,
      hint: missingSecretHint(source.secret),
    };
    return scan;
  }
  if (!token.ok) {
    // Dashboard sources (decision 56): removed while the scan ran, or stored with a different CHANNEL_SECRET_KEY.
    scan.status = "failing";
    scan.error =
      token.reason === "undecryptable"
        ? { message: "The stored token can't be decrypted.", httpStatus: null, hint: "CHANNEL_SECRET_KEY changed. Select Replace token and add the token again." }
        : { message: "The token was removed.", httpStatus: null, hint: "Add the token again on the Sources page." };
    scan.errors.push({ sourceId: source.id, sourceLabel: scan.label, scope: scan.label, resource: "Token check", ...scan.error, secretName: source.secret });
    return scan;
  }

  const api = new CloudflareClient(token.value, beat);
  const addError = (scope: string, resource: string, error: CloudflareApiError, hint: string) =>
    scan.errors.push({
      sourceId: source.id,
      sourceLabel: scan.label,
      scope,
      resource,
      httpStatus: error.status,
      message: error.message,
      hint,
      secretName: source.secret,
    });

  // 1. The source's own token: proves the secret works and gives its expiry (Sources "Token expires").
  try {
    let verified: { id: string; status: string; expires_on?: string | null };
    if (source.kind === "account") {
      try {
        verified = (await api.get<typeof verified>(`/accounts/${source.accountId}/tokens/verify`)).result;
      } catch (error) {
        // A user-owned token can also scan an account; it verifies on the user endpoint.
        const e = asApiError(error);
        if (e.status !== 400 && e.status !== 401 && e.status !== 403 && e.status !== 404) throw e;
        verified = (await api.get<typeof verified>("/user/tokens/verify")).result;
      }
    } else {
      verified = (await api.get<typeof verified>("/user/tokens/verify")).result;
    }
    scan.token = { id: verified.id, status: verified.status, expiresAt: iso(verified.expires_on) };
    if (verified.status !== "active") throw new CloudflareApiError(`The token is ${verified.status}`, 401);
  } catch (error) {
    const e = asApiError(error);
    scan.status = "failing";
    const hint = e.status === null || (e.status ?? 0) >= 429 ? errorHint(e, "", source) : errorHint(new CloudflareApiError(e.message, 401, e.codes), "", source);
    scan.error = { message: e.message, httpStatus: e.status, hint };
    addError(scan.label, "Token check", e, scan.error.hint);
    return scan;
  }

  if (source.kind === "user") {
    await collectUser(api, scan, addError);
  } else {
    await collectAccount(api, scan, addError, only);
  }

  const required = scan.resources.filter((r) => !r.optional);
  const failed = required.filter((r) => !r.ok || (r.zonesFailed?.length ?? 0) > 0);
  const allFailed = required.length > 0 && required.every((r) => !r.ok);
  scan.status = allFailed ? "failing" : failed.length > 0 ? "partial" : "ok";
  if (failed.length > 0) {
    const first = scan.errors[0];
    scan.error = first ? { message: first.message, httpStatus: first.httpStatus, hint: first.hint } : null;
  }
  return scan;
}

type AddError = (scope: string, resource: string, error: CloudflareApiError, hint: string) => void;

async function collectUser(api: CloudflareClient, scan: SourceScan, addError: AddError): Promise<void> {
  try {
    const user = (await api.get<{ id: string; email: string }>("/user")).result;
    scan.userEmail = user.email;
    scan.scope = { kind: "user", id: user.id, label: user.email };
    if (!scan.source.label) scan.label = user.email;
  } catch (error) {
    const e = asApiError(error);
    addError(scan.label, "User details", e, errorHint(e, "User Details Read", scan.source));
  }
  const resource: ResourceResult = {
    scopeId: scan.scope.id,
    scopeLabel: scan.scope.label,
    type: "user_tokens",
    ok: false,
    count: null,
    error: null,
    httpStatus: null,
    credentials: [],
  };
  try {
    const tokens = await api.list<ApiToken>("/user/tokens?include_expired=true");
    resource.credentials = tokens.map((t) => tokenRecord(t, "user_token", scan.scope, scan.userEmail));
    resource.ok = true;
    resource.count = tokens.length;
    // Decision 56: a dashboard token must stay read-only. If its owner widened it after adding it, stop using it.
    const own = tokens.find((t) => t.id === scan.token?.id);
    const extra = scan.source.origin === "dashboard" && own ? extraAccess(own.policies) : [];
    if (extra.length > 0) {
      resource.ok = false;
      resource.credentials = [];
      resource.count = null;
      resource.error = `The token can now do more than read your tokens (${extra.slice(0, 3).join(", ")}).`;
      scan.errors.push({
        sourceId: scan.source.id,
        sourceLabel: scan.label,
        scope: scan.scope.label,
        resource: RESOURCE_LABEL.user_tokens,
        httpStatus: null,
        message: resource.error,
        hint: TOKEN_MESSAGES.widened,
        secretName: scan.source.secret,
      });
    }
  } catch (error) {
    const e = asApiError(error);
    resource.error = e.message;
    resource.httpStatus = e.status;
    addError(scan.scope.label, RESOURCE_LABEL.user_tokens, e, errorHint(e, RESOURCE_PERMISSION.user_tokens, scan.source));
  }
  scan.resources.push(resource);
}

async function collectAccount(api: CloudflareClient, scan: SourceScan, addError: AddError, only: ReadonlySet<ResourceType> | null): Promise<void> {
  const want = (type: ResourceType) => !only || only.has(type);
  const accountId = scan.source.accountId;
  // parseSources() drops account sources without an account ID, so this only guards the type.
  if (!accountId) throw new Error(`Account source ${scan.source.id} has no account ID`);
  try {
    const account = (await api.get<{ id: string; name: string }>(`/accounts/${accountId}`)).result;
    scan.scope = { kind: "account", id: accountId, label: account.name };
    if (!scan.source.label) scan.label = account.name;
  } catch {
    // The configured label (or the account ID) is used instead.
  }
  const scope = scan.scope;
  const empty = (type: ResourceType): ResourceResult => ({
    scopeId: accountId,
    scopeLabel: scope.label,
    type,
    ok: false,
    count: null,
    error: null,
    httpStatus: null,
    credentials: [],
  });
  const fail = (result: ResourceResult, error: unknown) => {
    const e = asApiError(error);
    result.error = e.message;
    result.httpStatus = e.status;
    addError(scope.label, RESOURCE_LABEL[result.type], e, errorHint(e, RESOURCE_PERMISSION[result.type], scan.source));
  };

  const accountTokens = empty("account_tokens");
  const serviceTokens = empty("service_tokens");
  const certificates = empty("certificates");
  const zoneSpecs = ZONE_RESOURCES.filter((r) => want(r.type));
  const accountSpecs = ACCOUNT_RESOURCES.filter((r) => want(r.type));
  const zoneJobs = zoneSpecs.map((spec) => ({ spec, result: { ...empty(spec.type), optional: true } }));
  const accountJobs = accountSpecs.map((spec) => ({ spec, result: { ...empty(spec.type), optional: true } }));
  const zoneResults = zoneJobs.map((job) => job.result);
  const accountResults = accountJobs.map((job) => job.result);
  const wantZones = want("certificates") || zoneSpecs.length > 0;
  // Zone-level results this run reads: edge certificate packs (when wanted) and the wanted uploaded types.
  const zoneLevel = [...(want("certificates") ? [certificates] : []), ...zoneResults];

  await Promise.all([
    want("account_tokens") &&
    (async () => {
      try {
        const tokens = await api.list<ApiToken>(`/accounts/${accountId}/tokens?include_expired=true`);
        accountTokens.credentials = tokens.map((t) => tokenRecord(t, "account_token", scope, t.creator_email_at_creation ?? null));
        accountTokens.ok = true;
        accountTokens.count = tokens.length;
      } catch (error) {
        fail(accountTokens, error);
      }
    })(),
    want("service_tokens") &&
    (async () => {
      try {
        const tokens = await api.list<ServiceToken>(`/accounts/${accountId}/access/service_tokens`);
        serviceTokens.credentials = tokens.map((t) => serviceTokenRecord(t, scope));
        serviceTokens.ok = true;
        serviceTokens.count = tokens.length;
      } catch (error) {
        fail(serviceTokens, error);
      }
    })(),
    wantZones &&
    (async () => {
      let zones: { id: string; name: string }[];
      try {
        zones = await api.list<{ id: string; name: string }>(`/zones?account.id=${accountId}`);
      } catch (error) {
        const [first, ...rest] = zoneLevel;
        if (!first) return;
        fail(first, error);
        for (const r of rest) {
          r.error = first.error;
          r.httpStatus = first.httpStatus;
        }
        return;
      }
      for (const r of zoneLevel) {
        r.zonesOk = [];
        r.zonesFailed = [];
        r.zonesTotal = zones.length;
      }
      await mapLimit(zones, 4, async (zone) => {
        if (want("certificates")) try {
          const packs = await api.list<CertificatePack>(`/zones/${zone.id}/ssl/certificate_packs?status=all`);
          for (const pack of packs) {
            if (!MONITORED_PACK_TYPES.has(pack.type ?? "") || SKIPPED_PACK_STATUSES.has(pack.status ?? "")) continue;
            certificates.credentials.push(certificateRecord(pack, zone, scope, coveringPack(pack, packs)));
          }
          certificates.zonesOk?.push(zone.id);
        } catch (error) {
          const e = asApiError(error);
          certificates.zonesFailed?.push({ id: zone.id, name: zone.name, error: e.message });
          addError(`${scope.label} · ${zone.name}`, RESOURCE_LABEL.certificates, e, errorHint(e, "SSL and Certificates Read", scan.source));
        }
        // Uploaded and issued certificates in the zone (decision 41). A 403 means the token can't see them.
        for (const { spec, result } of zoneJobs) {
          try {
            for (const path of spec.paths(zone.id)) {
              const items = await api.list<Raw>(path);
              for (const item of items) {
                const record = spec.map(item, zone, scope);
                if (record) result.credentials.push(record);
              }
            }
            result.zonesOk?.push(zone.id);
          } catch (error) {
            const e = asApiError(error);
            result.zonesFailed?.push({ id: zone.id, name: zone.name, error: e.message });
            result.httpStatus = e.status;
            if (e.status !== 403) {
              addError(`${scope.label} · ${zone.name}`, RESOURCE_LABEL[spec.type], e, errorHint(e, RESOURCE_PERMISSION[spec.type], scan.source));
            }
          }
        }
      });
      for (const r of zoneLevel) {
        r.ok = zones.length === 0 || (r.zonesOk?.length ?? 0) > 0;
        r.count = r.credentials.length;
        if (!r.ok) r.error = r.zonesFailed?.[0]?.error ?? "Every zone failed";
      }
    })(),
    ...accountJobs.map(async ({ spec, result }) => {
      try {
        const items = await api.list<Raw>(spec.path(accountId));
        result.credentials = items.map((item) => spec.map(item, scope)).filter((r): r is NormalizedCredential => r !== null);
        result.ok = true;
        result.count = result.credentials.length;
      } catch (error) {
        const e = asApiError(error);
        result.error = e.message;
        result.httpStatus = e.status;
        if (e.status !== 403) addError(scope.label, RESOURCE_LABEL[spec.type], e, errorHint(e, RESOURCE_PERMISSION[spec.type], scan.source));
      }
    }),
    // Members (user token coverage) are read on full scans only.
    !only &&
    (async () => {
      try {
        const members = await api.list<{ status?: string; user?: { email?: string }; email?: string }>(`/accounts/${accountId}/members`);
        scan.members = [...new Set(members.map((m) => (m.user?.email ?? m.email ?? "").toLowerCase()).filter(Boolean))].sort();
      } catch {
        scan.members = null;
      }
    })(),
    // Managed OAuth settings (decision 61), on full scans like members. Optional: a 403 only hides them; other errors
    // are recorded and keep the last list.
    !only &&
    (async () => {
      try {
        const apps = await api.list<Raw>(`/accounts/${accountId}/access/apps`);
        scan.oauthApps = apps
          .map(managedOAuthApp)
          .filter((a): a is ManagedOAuthAppSettings => a !== null)
          .slice(0, MAX_OAUTH_APPS);
      } catch (error) {
        const e = asApiError(error);
        if (e.status === 403) scan.oauthApps = null;
        else addError(scope.label, OAUTH_APPS_LABEL, e, errorHint(e, OAUTH_APPS_PERMISSION, scan.source));
      }
    })(),
  ]);

  scan.resources.push(
    ...[accountTokens, serviceTokens].filter((r) => want(r.type)),
    ...zoneLevel,
    ...accountResults,
  );
}
