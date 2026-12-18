// API contract from docs/ux/ux-spec.md section 13.2, shared by the Worker and the dashboard. Keep the two in sync.
import type { Network } from "./network.ts";

export type { Network };

export type ISO = string;
export type Role = "admin" | "viewer";
export type { CredentialStatus, CredentialType } from "./credentials.ts";
import type { CredentialStatus, CredentialType, Thresholds } from "./credentials.ts";
import type { OAuthFinding } from "./oauth.ts";
export type { OAuthFinding };
export type Scope = { kind: "account" | "user"; id: string; label: string | null };
export type ApiErrorBody = { error: { code: string; message: string; fields?: Record<string, string> } };

export interface Me {
  email: string;
  role: Role;
}

export interface ScanRunSummary {
  id: string;
  trigger: "cron" | "manual";
  triggeredBy: string | null;
  startedAt: ISO;
  finishedAt: ISO | null;
  status: "running" | "succeeded" | "partial" | "failed" | "interrupted";
  credentialsFound: number | null;
  alertsSent: number | null;
  errorCount: number;
  /** Type page slug (`TYPE_PAGES`) for a scoped scan, or null for a scan of every credential (decision 45). */
  scope: string | null;
}

export interface ScanRunDetail extends ScanRunSummary {
  errors: {
    sourceId: string;
    sourceLabel: string;
    scope: string;
    resource: string;
    httpStatus: number | null;
    message: string;
    hint: string;
    /** The source's Worker secret; null for user tokens added on the Sources page (decision 56). */
    secretName: string | null;
  }[];
  errorsTruncated: boolean;
}

export interface StatusResponse {
  now: ISO;
  /** The latest finished scan of every credential (scoped scans are left out, decision 45). */
  lastRun: ScanRunSummary | null;
  /** The scan in progress, of any scope. */
  running: ScanRunSummary | null;
  /** Per type page slug: the latest finished scan that covered it (a full scan or that page's own). */
  pageRuns: Record<string, ScanRunSummary | null>;
  /** The latest full scan that succeeded or partly succeeded. */
  lastSuccessfulAt: ISO | null;
  nextScheduledAt: ISO;
  /** now - lastSuccessfulAt > 13 h; false when lastSuccessfulAt is null */
  stale: boolean;
  failedSources: { id: string; label: string; error: string }[];
  sourcesConfigured: number;
  enabledChannels: number;
  /** Alerts with at least 1 failed delivery that can still be retried (less than 7 days old). */
  failedAlerts: number;
  counts: { needsAction: number; noExpiry: number; muted: number; all: number };
  /** Per credential type, for the type pages' sidebar counts (decision 41). */
  typeCounts: Partial<Record<CredentialType, { total: number; needsAction: number }>>;
  scopes: Scope[];
}

export interface CredentialRow {
  id: string;
  type: CredentialType;
  name: string | null;
  identifier: string | null;
  scope: Scope;
  zoneName: string | null;
  expiresAt: ISO | null;
  lastUsedAt: ISO | null;
  lastUsedApplicable: boolean;
  status: CredentialStatus;
  statusReason: string | null;
  muted: boolean;
  notRefreshed: boolean;
  lastSeenAt: ISO;
  isScannerToken: boolean;
  owner: string | null;
  cloudflareId: string;
  searchText: string;
  cloudflareUrl: string;
  createdAt: ISO | null;
  /** API tokens only. */
  modifiedAt: ISO | null;
  /** API tokens only: the first 2 permission groups and the total. */
  permissions: { names: string[]; total: number } | null;
  /** API tokens only; null when no source can read audit logs for this token's accounts (decision 37). */
  usage: UsageSummary | null;
}

export interface UsageSummary {
  /** Requests in the 7-day usage window. */
  requests: number;
  /** 42 four-hour buckets, oldest first, covering the usage window. */
  series: number[];
  /** Distinct source IPs in the window. */
  ipCount: number;
  last: { at: ISO; ip: string | null; network: Network | null; client: string | null; rayId: string | null } | null;
}

export interface UsageDetail {
  available: boolean;
  /** Why usage isn't available, when it isn't. */
  reason: string | null;
  window: { start: ISO; end: ISO } | null;
  requests: number;
  errors: number;
  /** 168 hours, oldest first. */
  hourly: { hour: ISO; requests: number; errors: number }[];
  ips: { ip: string; network: Network | null; requests: number; errors: number; lastAt: ISO; client: string | null }[];
  clients: { client: string | null; requests: number }[];
  recent: {
    at: ISO;
    ip: string | null;
    network: Network | null;
    method: string | null;
    path: string | null;
    status: number | null;
    rayId: string | null;
    client: string | null;
    action: string | null;
  }[];
}

export interface CredentialsResponse {
  items: CredentialRow[];
  truncated: boolean;
  generatedAt: ISO;
  /** The 7-day window the usage numbers cover; null when no source can read audit logs. */
  usageWindow: { start: ISO; end: ISO } | null;
}

export type AlertKind = "threshold" | "expired" | "attention" | "source_failing";
export type AlertStatus = "pending" | "sent" | "partial" | "failed" | "skipped";

export interface Delivery {
  channelId: string;
  channelName: string;
  channelDeleted: boolean;
  status: "pending" | "sent" | "failed";
  error: string | null;
  attemptedAt: ISO | null;
  attempts: number;
}

export interface AlertSummary {
  id: string;
  createdAt: ISO;
  kind: AlertKind;
  thresholdDays: number | null;
  status: AlertStatus;
  skipReason: "superseded" | "renewed" | null;
  supersededBy: number | null;
  deliveries: Delivery[];
  nextRetryAt: ISO | null;
  /** The credential's expiry when the alert was created; null when it had none (decision 64: never issued). */
  expiresAt?: ISO | null;
}

export interface Mute {
  by: string;
  at: ISO;
  reason: "intentional" | "unused" | "planned" | "exception" | "other";
  note: string | null;
  /** null = until renewed or deleted */
  until: ISO | null;
}

export interface CredentialDetail extends CredentialRow {
  cloudflareState: string | null;
  removedAt: ISO | null;
  /** Set with removedAt: no longer in Cloudflare, or its source was taken out of the monitor (decision 55). */
  removedReason: "not_found" | "source_removed" | null;
  mute: Mute | null;
  effectiveThresholds: number[];
  renewalWindowDays: number | null;
  nextAlert: { thresholdDays: number; at: ISO } | null;
  expiryAlertSentAt: ISO | null;
  notRefreshedReason: { sourceLabel: string; error: string; at: ISO } | null;
  token?: {
    prefix: string | null;
    suffix: string | null;
    permissions: string[];
    ipRanges: number;
    notBefore: ISO | null;
  };
  serviceToken?: {
    clientId: string;
    duration: string;
    tags: Record<string, string>;
    leak: { reportedAt: ISO; reporter: string; url: string | null } | null;
  };
  certificate?: {
    hosts: string[];
    validityDays: 14 | 30 | 90 | 365 | null;
    certificateAuthority: "lets_encrypt" | "google" | "ssl_com" | null;
    validationMethod: "txt" | "http" | "email" | null;
    packStatus: string;
    validationErrors: string[];
    certificates: { id: string; signature: string | null; expiresAt: ISO | null; status: string }[];
    /** Decision 64: for a pack whose validation timed out, an active certificate in the zone that covers every host. */
    coveredBy?: CoveringCertificate;
  };
  alerts: AlertSummary[];
  alertsTotal: number;
  /** API tokens only. */
  usageDetail?: UsageDetail;
  /** Uploaded and issued certificates (decision 41). */
  uploadedCertificate?: {
    hosts: string[];
    commonName: string | null;
    issuer: string | null;
    serialNumber: string | null;
    signature: string | null;
    state: string | null;
    kind: string | null;
    ca: boolean | null;
    inUse: boolean | null;
    validityDays: number | null;
    fingerprint: string | null;
  };
}

export interface AlertRow extends AlertSummary {
  subject:
    | {
        kind: "credential";
        id: string;
        name: string;
        type: CredentialType;
        scopeLabel: string | null;
        removed: boolean;
      }
    | { kind: "source"; id: string; label: string };
  expiresAt: ISO | null;
}

export interface AlertsResponse {
  items: AlertRow[];
  total: number;
  page: number;
  perPage: 50;
  /** Same as StatusResponse.failedAlerts */
  failedCount: number;
  channels: { id: string; name: string; deleted: boolean }[];
  credential: { id: string; name: string } | null;
}

export interface Source {
  id: string;
  label: string;
  kind: "account" | "user";
  /** "config": in SCAN_SOURCES with a Worker secret. "dashboard": a user token added on the Sources page (decision 56). */
  origin: "config" | "dashboard";
  /** The Worker secret that holds the token; null for dashboard sources. */
  secretName: string | null;
  /** Dashboard sources: who added the token and when. */
  added: { by: string; at: ISO } | null;
  status: "ok" | "partial" | "failing" | "missing_secret" | "never_scanned";
  consecutiveFailures: number;
  lastScannedAt: ISO | null;
  lastError: { message: string; httpStatus: number | null; hint: string } | null;
  token: { id: string; status: string; expiresAt: ISO | null; credentialId: string | null } | null;
  coverage: {
    accountId: string;
    accountName: string;
    resources: {
      type:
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
      ok: boolean;
      count: number | null;
      zonesOk?: number;
      zonesTotal?: number;
      error: string | null;
      /** Added in decision 41: a failure here doesn't change the source status. */
      optional?: boolean;
      httpStatus?: number | null;
    }[];
  }[];
  userEmail: string | null;
  /** Account sources: whether token usage can be read from the audit logs (decision 37). */
  usage: { ok: boolean; error: string | null; syncedThrough: ISO | null; partial: boolean } | null;
}

export interface SourcesResponse {
  sources: Source[];
  schedule: { cron: string; nextAt: ISO };
  userCoverage: {
    available: boolean;
    totalMembers: number;
    covered: string[];
    uncovered: string[];
    uncoveredTruncated: boolean;
    /** Accounts whose members couldn't be read (no Account Settings Read), left out of the total. */
    unreadableAccounts: string[];
  };
  /** API tokens used in the audit logs' 7-day window that no source monitors (decision 57). */
  unknownTokens: {
    /** False when no account source can read audit logs (Account Settings Read). */
    available: boolean;
    window: { start: ISO; end: ISO } | null;
    items: UnknownToken[];
    truncated: boolean;
  };
  recentRuns: ScanRunSummary[];
}

/** Access applications with managed OAuth, read by account sources on full scans (decision 61). */
export interface ManagedOAuthSummary {
  /** False until a full scan has tried to read an account's Access applications. */
  checked: boolean;
  /** At least one account source can read Access applications (Zero Trust Read or Access: Apps and Policies Read). */
  available: boolean;
  /** Apps with a finding first, then by name. */
  apps: ManagedOAuthApp[];
  /** Accounts whose sources can't read Access applications. */
  unreadableAccounts: string[];
}

/** GET /api/oauth (decision 63): OAuth sign-ins to the Cloudflare API, and Access applications with managed OAuth. */
export interface OAuthResponse {
  signIns: OAuthSignIns;
  managedOAuth: ManagedOAuthSummary;
}

/**
 * Requests made with OAuth tokens (the cf CLI, Wrangler, MCP servers) in the audit logs' 7-day window. Cloudflare
 * doesn't list OAuth authorizations or when they end, so this is activity, not a list of sign-ins that are still valid.
 */
export interface OAuthSignIns {
  /** False until a scan has tried to read any account's audit logs. */
  checked: boolean;
  /** False until an account source has read its audit logs (Account Settings Read). */
  available: boolean;
  window: { start: ISO; end: ISO } | null;
  /**
   * Every account source's account and its last audit log read: `read`, `no_permission` (403: no Account Settings
   * Read), `failing` (another error; Sources shows it), or `not_read` (no scan has tried yet).
   */
  accounts: { id: string; name: string | null; state: "read" | "no_permission" | "failing" | "not_read"; error: string | null }[];
  /** People who used OAuth in the window, most recent first. */
  people: OAuthPerson[];
  truncated: boolean;
}

export interface OAuthPerson {
  userId: string;
  /** Null when no audit event in the window had it. */
  email: string | null;
  requests: number;
  /** Requests the audit logs record as create, update, or delete. */
  changes: number;
  errors: number;
  lastSeenAt: ISO;
  /** From the user agent, such as "cf CLI 1.1.0" or "Wrangler 4.130.0"; most used first. */
  clients: { client: string | null; requests: number; lastSeenAt: ISO }[];
  accounts: { id: string; name: string | null }[];
  /** Newest first, up to 10. */
  ips: { ip: string; network: Network | null; requests: number; lastSeenAt: ISO }[];
  /** Newest first, up to 10. */
  recentChanges: {
    at: ISO;
    accountId: string;
    action: string | null;
    method: string | null;
    path: string | null;
    status: number | null;
    client: string | null;
    ip: string | null;
  }[];
}

/** Decision 64: the certificate pack that serves a timed-out pack's hostnames instead. */
export interface CoveringCertificate {
  packId: string;
  packType: string;
  /** The host patterns that cover the hostnames, such as `*.example.com`. */
  hosts: string[];
  /** When its first active certificate expires. Coverage only counts until then. */
  expiresAt: ISO;
  /** The covering pack's credential in this monitor, when the detail page found it. */
  credentialId?: string | null;
}

/** An Access application's managed OAuth settings as a scan stores them (decision 61). */
export interface ManagedOAuthAppSettings {
  appId: string;
  name: string;
  /** Access application type: `self_hosted`, `mcp`, `mcp_portal`, `end_user`, and so on. */
  type: string;
  domain: string | null;
  /** How long a grant (the refresh token) lasts, as Access stores it ("730h"). Null: Cloudflare's default. */
  grantDuration: string | null;
  /** How long each access token lasts ("15m"). Null: Cloudflare's default, 15 minutes. */
  accessTokenLifetime: string | null;
  /** Dynamic client registration, or null when it's off. */
  clientRegistration: { anyLocalhost: boolean; anyLoopback: boolean; allowedUris: string[] } | null;
  /** The device authorization grant (RFC 8628) is on. */
  deviceAuthorization: boolean;
}

export interface ManagedOAuthApp extends ManagedOAuthAppSettings {
  account: { id: string; name: string };
  /** Settings longer than Cloudflare recommends for CLI and agent clients (`shared/oauth.ts`). */
  findings: OAuthFinding[];
  /** This application's settings page in the Cloudflare dashboard. */
  cloudflareUrl: string;
}

export interface UnknownToken {
  tokenId: string;
  /** The token name from the audit logs; account tokens don't always have one. */
  name: string | null;
  /** "user": a user API token owned by `ownerEmail`. "account": an account API token. */
  kind: "user" | "account" | "other";
  ownerEmail: string | null;
  /** The owner already has a user token source, so the token shows up after their next successful scan. */
  ownerCovered: boolean;
  accounts: { id: string; name: string | null }[];
  /** Requests in the window. */
  requests: number;
  lastUsedAt: ISO;
  last: { ip: string | null; network: Network | null; client: string | null } | null;
}

/** POST /api/sources/user-tokens (decision 56). `replaceId` makes sure a replacement belongs to the same person. */
export interface AddUserTokenInput {
  token: string;
  replaceId?: string;
}

export interface AddUserTokenResponse {
  sourceId: string;
  /** The token owner's Cloudflare email. */
  email: string;
  replaced: boolean;
  /** The added token's own expiry, so the dashboard can mention it. */
  expiresAt: ISO | null;
}

export interface Channel {
  id: string;
  name: string;
  type: "email" | "webhook";
  enabled: boolean;
  recipients?: string[];
  webhook?: {
    urlDisplay: string;
    authHeaderName: string | null;
    hasAuthHeader: boolean;
    hasSigningSecret: boolean;
  };
  lastDelivery: { status: "sent" | "failed"; at: ISO; error: string | null; test: boolean } | null;
  updatedBy: string;
  updatedAt: ISO;
}

/** Secret fields: omitted = keep, null = remove. */
export interface ChannelInput {
  name: string;
  type: "email" | "webhook";
  enabled: boolean;
  recipients?: string[];
  webhook?: {
    url?: string;
    authHeaderName?: string | null;
    authHeaderValue?: string | null;
    signingSecret?: string | null;
  };
}

export interface TestResult {
  ok: boolean;
  message: string;
  httpStatus: number | null;
  at: ISO;
}

/** Microsoft 365 clouds (decision 58): Global and GCC use the same endpoints; GCC High and DoD have their own. */
export type GraphCloud = "global" | "usgov" | "dod";

/** GET /api/settings/email (decision 58): how email channels send. Secrets are never returned. */
export interface EmailDelivery {
  provider: "cloudflare" | "microsoft365";
  /** The Worker has the Email Service binding (EMAIL). Without it, only Microsoft 365 can send email. */
  cloudflareAvailable: boolean;
  /** Cloudflare Email Service sender: the ALERT_FROM Worker variable. */
  cloudflareFrom: string | null;
  /** Kept when the provider is switched back to Cloudflare, so switching again needs nothing re-entered. */
  microsoft365: {
    cloud: GraphCloud;
    tenantId: string;
    clientId: string;
    sender: string;
    hasClientSecret: boolean;
    /** Entered by the admin (YYYY-MM-DD); Microsoft doesn't tell the app when its secret expires. */
    secretExpiresAt: string | null;
  } | null;
  /** The address emails come from with the current provider; null when email can't be sent. */
  from: string | null;
  updatedBy: string | null;
  updatedAt: ISO | null;
}

/** PUT /api/settings/email. `clientSecret` omitted = keep the stored one. */
export interface EmailDeliveryInput {
  provider: "cloudflare" | "microsoft365";
  microsoft365?: {
    cloud: GraphCloud;
    tenantId: string;
    clientId: string;
    sender: string;
    clientSecret?: string;
    secretExpiresAt?: string | null;
  };
}

export interface Settings {
  /** Allowed values: 90, 60, 30, 14, 7, 3, 1. The API always stores 1 in certificates. */
  /** One list per threshold group (`THRESHOLD_GROUPS`, decision 46). */
  thresholds: Thresholds;
  /** Default true */
  sourceFailureAlerts: boolean;
  /** null when ALERT_FROM isn't set */
  alertFrom: string | null;
  updatedBy: string | null;
  updatedAt: ISO | null;
}

export interface AdminEntry {
  email: string;
  /** "config": listed in ADMIN_EMAILS and can't be removed here. "dashboard": added on the Admins page. */
  source: "config" | "dashboard";
  addedBy: string | null;
  addedAt: ISO | null;
  lastSeenAt: ISO | null;
}

export interface PersonEntry {
  email: string;
  role: Role;
  lastSeenAt: ISO;
}

export interface AdminsResponse {
  admins: AdminEntry[];
  /** Everyone who has signed in, newest first (up to 200). */
  people: PersonEntry[];
}

/**
 * GET /api/overview?from=&to=&offset= (decision 42). `offset` is the browser's UTC offset in minutes, so chart
 * buckets start at local midnight or on the hour. Snapshot numbers are as of now; activity numbers cover the range.
 */
export interface OverviewResponse {
  range: { from: ISO; to: ISO };
  generatedAt: ISO;
  credentials: {
    total: number;
    needsAction: number;
    attention: number;
    expired: number;
    expiring: number;
    /** Not muted or disabled, expiring within the next 30 days. */
    expiringNext30: number;
    noExpiry: number;
    muted: number;
    disabled: number;
    byType: { type: CredentialType; total: number; needsAction: number; expiringNext30: number; noExpiry: number }[];
    nextToExpire: { id: string; name: string; type: CredentialType; scopeLabel: string | null; expiresAt: ISO; status: CredentialStatus }[];
    /** In the range: first seen by a scan, removed from Cloudflare, and expiry dates that passed. */
    firstSeen: number;
    removed: number;
    expiredInRange: number;
  };
  activity: {
    /** Chart bucket size in minutes. */
    bucketMinutes: number;
    alertsCreated: number;
    alertsByKind: Partial<Record<AlertKind, number>>;
    /** Digest emails and webhook calls that were sent or failed. */
    messagesSent: number;
    messagesFailed: number;
    /** Alerts included in sent messages; one alert counts once per channel. */
    alertDeliveriesSent: number;
    scans: { total: number; succeeded: number; partial: number; failed: number };
    series: { at: ISO; alerts: number; sent: number; failed: number }[];
  };
  usage: {
    available: boolean;
    /** Oldest usage hour kept (8 days); earlier parts of the range have no usage data. */
    since: ISO | null;
    bucketMinutes: number;
    requests: number;
    errors: number;
    tokensUsed: number;
    topTokens: { id: string; name: string; type: CredentialType; requests: number }[];
    series: { at: ISO; requests: number; errors: number }[];
  };
  /** Decision 63: OAuth sign-ins in the range (kept 8 days, like usage), and managed OAuth settings now. */
  oauth: {
    /** False until a scan has tried to read any account's audit logs. */
    checked: boolean;
    available: boolean;
    since: ISO | null;
    people: number;
    requests: number;
    changes: number;
    /** Access applications with managed OAuth settings longer than recommended. */
    flaggedApps: number;
  };
  /** `visitedInRange` is null unless the range ends now (only each person's latest visit is kept). */
  people: { admins: number; viewers: number; visitedInRange: number | null };
  sources: { total: number; ok: number; failing: number };
  channels: { total: number; enabled: number };
}
