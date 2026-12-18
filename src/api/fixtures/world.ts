// Fixture data sets for docs/ux/ux-spec.md section 13.3. Names are neutral (decision 27).
import { DEFAULT_THRESHOLDS, NEEDS_ACTION } from "../../../shared/credentials.ts";
import { accessAppUrl } from "../../../shared/labels.ts";
import { oauthFindings } from "../../../shared/oauth.ts";
import { FIXTURE_NOW } from "../../lib/clock";
import type { FixtureName } from "../../lib/overrides";
import type {
  AlertRow,
  Channel,
  CredentialDetail,
  EmailDelivery,
  ManagedOAuthApp,
  ManagedOAuthAppSettings,
  ManagedOAuthSummary,
  Me,
  Mute,
  OAuthResponse,
  OAuthSignIns,
  ScanRunDetail,
  ScanRunSummary,
  Scope,
  Settings,
  Source,
  SourcesResponse,
  StatusResponse,
} from "../types";
import {
  HOUR_MS,
  accountId,
  buildCredential,
  hexId,
  hoursAgo,
  iso,
  rng,
  toRow,
  uuid,
  type CredentialSpec,
} from "./build";

export const ACCOUNTS: Scope[] = [
  { kind: "account", id: accountId(1), label: "Acme - Production" },
  { kind: "account", id: accountId(2), label: "Acme - Staging" },
];
export const USERS: Scope[] = [
  { kind: "user", id: "usr_alexmorgan", label: "alex.morgan@example.com" },
  { kind: "user", id: "usr_samlee", label: "sam.lee@example.com" },
];
const [PROD, STAGING] = ACCOUNTS;
const [ALEX, SAM] = USERS;
const USER_EMAILS = USERS.flatMap((u) => (u.label ? [u.label] : []));
const ME: Me = { email: "alex.morgan@example.com", role: "admin" };
const OWNERS = ["alex.morgan@example.com", "sam.lee@example.com", "jordan.kim@example.com", null, null, null];

const ZONE_WORDS = [
  "www", "shop", "docs", "status", "careers", "research", "labs", "portal", "support", "cdn", "media", "static",
  "partners", "investors", "events", "learn", "community", "dev", "sandbox", "assets", "mail", "data", "maps",
  "pay", "id", "news", "blog", "help",
];
const PROD_ZONES = ZONE_WORDS.map((w) => `${w}.acme.example`);
/** The wildcard certificate that covers www.status.acme.example (decision 64). */
const COVERING_STATUS = { packId: uuid(9640), packType: "advanced", hosts: ["*.status.acme.example"], expiresAt: iso(FIXTURE_NOW + 64 * 86_400_000) };
const STAGING_ZONES = ["staging", "qa", "preview", "uat", "perf", "demo"].map((w) => `${w}.acme-test.example`);
const TOKEN_WORDS = [
  "terraform", "github-actions", "dns-sync", "cache-purge", "logpush", "waf-automation", "cert-renewal", "backup",
  "monitoring", "deploy", "analytics-export", "zero-trust-sync", "ci", "pages-build", "r2-upload", "workers-deploy",
];

// ---------------------------------------------------------------- channels

export function defaultChannels(): Channel[] {
  return [
    {
      id: "chn_email",
      name: "Security team email",
      type: "email",
      enabled: true,
      recipients: ["security@acme.example", "alex.morgan@example.com", "sam.lee@example.com"],
      lastDelivery: { status: "sent", at: "2026-12-10T18:00:07.000Z", error: null, test: false },
      updatedBy: "alex.morgan@example.com",
      updatedAt: "2026-11-20T15:12:00.000Z",
    },
    {
      id: "chn_webhook",
      name: "Splunk HEC",
      type: "webhook",
      enabled: true,
      webhook: {
        urlDisplay: "https://hec.splunk.acme.example/…",
        authHeaderName: "Authorization",
        hasAuthHeader: true,
        hasSigningSecret: true,
      },
      lastDelivery: { status: "sent", at: "2026-12-10T18:00:08.000Z", error: null, test: false },
      updatedBy: "sam.lee@example.com",
      updatedAt: "2026-11-21T10:02:00.000Z",
    },
  ];
}

// ---------------------------------------------------------------- credentials

const mute = (reason: Mute["reason"], note: string | null, daysAgo: number, by = "sam.lee@example.com"): Mute => ({
  by,
  at: iso(FIXTURE_NOW - daysAgo * 86_400_000),
  reason,
  note,
  until: null,
});

/** The 214 credentials in the `default` fixture (spec 13.3). */
function defaultSpecs(channels: Channel[]): CredentialSpec[] {
  const specs: CredentialSpec[] = [];
  let seed = 1;
  const add = (spec: Omit<CredentialSpec, "seed" | "alertChannels">) =>
    specs.push({ ...spec, seed: seed++, alertChannels: channels });
  const next = rng(42);
  const pick = <T,>(items: T[]) => items[Math.floor(next() * items.length)];

  // Needs attention, expired, expiring
  add({ type: "service_token", name: "ci-deploy-github", scope: STAGING, accountId: STAGING.id, days: 61, lastUsedHoursAgo: 2,
    leak: { hoursAgo: 2, reporter: "github", url: "https://github.com/acme/deploy-tools/blob/main/.env.example" }, tags: { environment: "ci" } });
  add({ type: "account_token", name: "terraform-staging", scope: STAGING, accountId: STAGING.id, days: -3, lastUsedHoursAgo: 41 * 24,
    owner: "jordan.kim@example.com", permissions: ["Workers Scripts Edit", "DNS Edit", "Zone Read", "Access: Apps and Policies Edit", "Account Settings Read", "Load Balancers Edit", "Page Rules Edit"] });
  add({ id: "crd_default", type: "account_token", name: "github-actions-deploy", scope: PROD, accountId: PROD.id, days: 6, lastUsedHoursAgo: 3,
    owner: "alex.morgan@example.com", createdDaysAgo: 359 });
  add({ type: "account_token", name: "splunk-logpush", scope: PROD, accountId: PROD.id, days: 12, lastUsedHoursAgo: 1, owner: "sam.lee@example.com",
    permissions: ["Logs Edit", "Zone Read"] });
  add({ type: "account_token", name: "credential-monitor-staging", scope: STAGING, accountId: STAGING.id, days: 12, lastUsedHoursAgo: 1,
    scanner: true, owner: "alex.morgan@example.com", permissions: ["Account API Tokens Read", "Access: Service Tokens Read", "Zone Read", "SSL and Certificates Read", "Account Settings Read"] });
  add({ type: "user_token", name: "wrangler-ci", scope: ALEX, days: 25, lastUsedHoursAgo: 30 });
  add({ type: "service_token", name: "monitoring-probe", scope: PROD, accountId: PROD.id, days: 4, lastUsedHoursAgo: 0.2, tags: { team: "sre" } });
  add({ type: "service_token", name: "backup-sync", scope: STAGING, accountId: STAGING.id, days: 21, lastUsedHoursAgo: 6 });
  add({ type: "certificate", name: "status.acme.example", scope: PROD, accountId: PROD.id, zone: "status.acme.example", days: 6,
    hosts: ["status.acme.example", "www.status.acme.example"] });

  // Muted (3), disabled (2)
  add({ type: "account_token", name: "legacy-backup-script", scope: PROD, accountId: PROD.id, days: 9, lastUsedHoursAgo: 90 * 24,
    muted: mute("unused", "Replaced by backup-sync. Will be deleted after the December change window.", 2) });
  add({ type: "service_token", name: "vendor-scanner", scope: PROD, accountId: PROD.id, days: 20, lastUsedHoursAgo: 12,
    muted: mute("planned", "Renewal scheduled with the vendor for Dec 18.", 1, "alex.morgan@example.com") });
  add({ type: "account_token", name: "break-glass-readonly", scope: PROD, accountId: PROD.id, days: null, lastUsedHoursAgo: null,
    muted: mute("exception", "Approved exception: emergency read-only access, stored offline.", 40, "alex.morgan@example.com") });
  add({ type: "user_token", name: "old-laptop", scope: SAM, days: 140, lastUsedHoursAgo: 200 * 24, disabled: true });
  add({ type: "account_token", name: "pages-build-legacy", scope: PROD, accountId: PROD.id, days: 210, lastUsedHoursAgo: 120 * 24, disabled: true });

  // Scanner tokens and no-expiry tokens
  add({ type: "account_token", name: "credential-monitor-prod", scope: PROD, accountId: PROD.id, days: 300, lastUsedHoursAgo: 1, scanner: true,
    owner: "alex.morgan@example.com", permissions: ["Account API Tokens Read", "Access: Service Tokens Read", "Zone Read", "SSL and Certificates Read", "Account Settings Read"] });
  add({ type: "user_token", name: "credential-monitor-read", scope: ALEX, days: 200, lastUsedHoursAgo: 1, scanner: true, permissions: ["API Tokens Read", "User Details Read"] });
  add({ type: "user_token", name: "credential-monitor-read", scope: SAM, days: null, lastUsedHoursAgo: 1, scanner: true, permissions: ["API Tokens Read", "User Details Read"] });
  for (let i = 0; i < 9; i++) {
    add({ type: "account_token", name: `${pick(TOKEN_WORDS)}-${["prod", "ops", "tools", "admin"][i % 4]}-${i + 1}`, scope: i < 6 ? PROD : STAGING,
      accountId: i < 6 ? PROD.id : STAGING.id, days: null, lastUsedHoursAgo: Math.round(next() * 900), owner: pick(OWNERS) });
  }
  for (let i = 0; i < 3; i++) {
    add({ type: "service_token", name: `${["kiosk", "build-agent", "legacy-sso"][i]}-service`, scope: PROD, accountId: PROD.id, days: null,
      lastUsedHoursAgo: Math.round(next() * 300), duration: "forever" });
  }
  add({ type: "user_token", name: "personal-scripts", scope: ALEX, days: null, lastUsedHoursAgo: 400 });

  // Certificates: 6 renewing, the rest OK
  const renewingDays = [16, 19, 22, 25, 27, 29];
  [...PROD_ZONES, ...STAGING_ZONES].forEach((zone, i) => {
    if (zone === "status.acme.example") return;
    const prod = i < PROD_ZONES.length;
    add({ type: "certificate", name: zone, scope: prod ? PROD : STAGING, accountId: prod ? PROD.id : STAGING.id, zone,
      days: i < renewingDays.length ? renewingDays[i] : 31 + Math.floor(next() * 58) });
  });

  // Decision 41: the other certificate types, 2 of them needing action.
  add({ type: "custom_hostname_certificate", name: "shop.customer-one.example", scope: PROD, accountId: PROD.id, zone: "saas.acme.example",
    days: null, packStatus: "validation_timed_out", hosts: ["shop.customer-one.example"],
    validationErrors: ["TXT record _acme-challenge.shop.customer-one.example not found"] });
  add({ type: "custom_hostname_certificate", name: "app.customer-two.example", scope: PROD, accountId: PROD.id, zone: "saas.acme.example",
    days: 64, hosts: ["app.customer-two.example"] });
  // Decision 64: two edge certificates Cloudflare never issued (validation timed out). Another certificate covers the
  // first one's hostname, so only the second needs action.
  add({ type: "certificate", name: "www.status.acme.example", scope: PROD, accountId: PROD.id, zone: "status.acme.example",
    days: null, packStatus: "validation_timed_out", hosts: ["www.status.acme.example"], validityDays: 90, coveredBy: COVERING_STATUS });
  add({ type: "certificate", name: "beta.labs.acme.example", scope: PROD, accountId: PROD.id, zone: "labs.acme.example",
    days: null, packStatus: "validation_timed_out", hosts: ["beta.labs.acme.example"], validityDays: 90 });
  // A pack Cloudflare is still issuing: "Not issued yet", Renewing.
  add({ type: "certificate", name: "new.docs.acme.example", scope: PROD, accountId: PROD.id, zone: "docs.acme.example",
    days: null, packStatus: "pending_validation", hosts: ["new.docs.acme.example"], validityDays: 90 });
  add({ type: "custom_certificate", name: "legacy.acme.example", scope: PROD, accountId: PROD.id, zone: "legacy.acme.example", days: 11,
    certKind: "Ubiquitous bundle", issuer: "DigiCert Global G2 TLS RSA SHA256 2020 CA1", issuedFor: 397 });
  ["api", "shop", "auth"].forEach((word, i) => {
    add({ type: "origin_certificate", name: `${word}.acme.example`, scope: PROD, accountId: PROD.id, zone: `${word}.acme.example`,
      days: [5400, 870, 40][i], certKind: "RSA", issuer: "Cloudflare Origin CA", issuedFor: [5475, 5475, 365][i] });
  });
  add({ type: "aop_certificate", name: "Zone-level client certificate", scope: PROD, accountId: PROD.id, zone: "api.acme.example", days: 190,
    certKind: "Zone-level", issuer: "Cloudflare Origin Pull CA", issuedFor: 730 });
  add({ type: "client_certificate", name: "iot-gateway-07", scope: PROD, accountId: PROD.id, zone: "devices.acme.example", days: 23,
    certKind: "API Shield", issuer: "Cloudflare Managed CA for Acme", issuedFor: 365 });
  add({ type: "client_certificate", name: "partner-sync", scope: PROD, accountId: PROD.id, zone: "devices.acme.example", days: 300,
    certKind: "API Shield", issuer: "Cloudflare Managed CA for Acme", issuedFor: 365 });
  add({ type: "mtls_certificate", name: "payments-origin-ca", scope: PROD, accountId: PROD.id, days: 410, certKind: "CA certificate",
    issuer: "Acme Internal Root CA", issuedFor: 1825 });
  add({ type: "access_certificate", name: "Acme device CA", scope: PROD, accountId: PROD.id, days: 52, certKind: "Root CA",
    issuer: "Acme Device Root CA", hosts: ["vpn.acme.example", "admin.acme.example"], issuedFor: 1095 });
  add({ type: "gateway_certificate", name: "Gateway CA (2026)", scope: PROD, accountId: PROD.id, days: 1520, certKind: "Cloudflare-managed CA",
    issuer: "Gateway CA - Cloudflare Managed", issuedFor: 1825, certState: "active" });
  add({ type: "gateway_certificate", name: "Gateway CA (2021)", scope: PROD, accountId: PROD.id, days: 85, certKind: "Cloudflare-managed CA",
    issuer: "Gateway CA - Cloudflare Managed", issuedFor: 1825, certState: "inactive" });

  // Fill the rest with OK tokens until there are 214 credentials.
  const counts = { account_token: [91, 9], service_token: [40, 20], user_token: [12, 8] } as const;
  const have = (type: keyof typeof counts, scope: Scope) => specs.filter((s) => s.type === type && s.scope.id === scope.id).length;
  const fill = (type: keyof typeof counts, scope: Scope, target: number) => {
    let n = have(type, scope);
    while (n < target) {
      const accountScoped = scope.kind === "account";
      add({
        type,
        name: `${pick(TOKEN_WORDS)}-${type === "service_token" ? "svc" : "token"}-${seed}`,
        scope,
        accountId: accountScoped ? scope.id : undefined,
        days: 35 + Math.floor(next() * 330),
        lastUsedHoursAgo: next() < 0.15 ? null : Math.round(next() * 1500),
        owner: type === "account_token" ? pick(OWNERS) : undefined,
      });
      n++;
    }
  };
  fill("account_token", PROD, counts.account_token[0]);
  fill("account_token", STAGING, counts.account_token[1]);
  fill("service_token", PROD, counts.service_token[0]);
  fill("service_token", STAGING, counts.service_token[1]);
  fill("user_token", ALEX, counts.user_token[0]);
  fill("user_token", SAM, counts.user_token[1]);
  return specs;
}

function largeSpecs(channels: Channel[]): CredentialSpec[] {
  const next = rng(7);
  const accounts: Scope[] = Array.from({ length: 12 }, (_, i) => ({
    kind: "account",
    id: accountId(i + 1),
    label: `Acme - Regional operations account ${i + 1}`,
  }));
  const users: Scope[] = Array.from({ length: 6 }, (_, i) => ({
    kind: "user",
    id: `usr_large_${i + 1}`,
    label: `security.engineer.${i + 1}@example.com`,
  }));
  const longName =
    "regional-edge-configuration-automation-pipeline-for-multi-account-dns-and-certificate-management-service-account";
  const specs: CredentialSpec[] = [];
  for (let i = 0; i < 600; i++) {
    const r = next();
    const type = r < 0.35 ? "account_token" : r < 0.55 ? "service_token" : r < 0.7 ? "user_token" : "certificate";
    const scope = type === "user_token" ? users[i % users.length] : accounts[i % accounts.length];
    const zone = type === "certificate" ? `zone-${i}.region-${(i % 12) + 1}.acme.example` : undefined;
    const roll = next();
    const days = roll < 0.04 ? -Math.ceil(next() * 20) : roll < 0.2 ? Math.floor(next() * 30) : roll < 0.3 ? null : 31 + Math.floor(next() * 300);
    specs.push({
      id: i === 0 ? "crd_large_token" : i === 1 ? "crd_large_cert" : undefined,
      seed: 10_000 + i,
      type: i === 0 ? "account_token" : i === 1 ? "certificate" : type,
      name: i < 2 || i % 37 === 0 ? `${longName}-${i}` : `${TOKEN_WORDS[i % TOKEN_WORDS.length]}-${i}`,
      scope: i === 1 ? accounts[0] : i === 0 ? accounts[0] : scope,
      accountId: scope.kind === "account" ? scope.id : undefined,
      zone: i === 1 ? "zone-1.region-1.acme.example" : zone,
      days: type === "certificate" && days === null ? 45 : days,
      lastUsedHoursAgo: Math.round(next() * 2000),
      owner: OWNERS[i % OWNERS.length],
      hosts: i === 1 ? Array.from({ length: 50 }, (_, h) => `host-${h + 1}.zone-1.region-1.acme.example`) : undefined,
      permissions: i === 0 ? Array.from({ length: 30 }, (_, p) => `Permission group ${p + 1} Edit`) : undefined,
      muted: i % 53 === 0 && i > 1 ? mute("planned", "Rotation scheduled.", 3) : undefined,
      disabled: i % 71 === 0 && i > 1,
      scanner: i % 50 === 2,
      notRefreshed: i % 43 === 0 && i > 1 ? { sourceLabel: scope.label ?? "", error: "HTTP 403 Forbidden", hoursAgo: 7 } : undefined,
      leak: type === "service_token" && i % 97 === 0 ? { hoursAgo: 5, reporter: "github", url: null } : undefined,
      packStatus: type === "certificate" && i % 59 === 0 ? "validation_timed_out" : undefined,
      alertChannels: channels,
    });
  }
  return specs;
}

// ---------------------------------------------------------------- alerts

function alertRows(credentials: CredentialDetail[]): AlertRow[] {
  const rows: AlertRow[] = [];
  for (const credential of credentials) {
    for (const alert of credential.alerts) {
      rows.push({
        ...alert,
        subject: {
          kind: "credential",
          id: credential.id,
          name: credential.name ?? "Unnamed token",
          type: credential.type,
          scopeLabel: credential.scope.label,
          removed: Boolean(credential.removedAt),
        },
        expiresAt: credential.expiresAt,
      });
    }
  }
  return rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

// ---------------------------------------------------------------- runs and sources

function cronRun(slotMs: number, found: number, overrides: Partial<ScanRunSummary> = {}): ScanRunSummary {
  return {
    id: `run_${new Date(slotMs).toISOString().slice(0, 13).replace(/[-T]/g, "")}`,
    trigger: "cron",
    triggeredBy: null,
    startedAt: iso(slotMs),
    finishedAt: iso(slotMs + 6_000),
    status: "succeeded",
    credentialsFound: found,
    alertsSent: 0,
    errorCount: 0,
    scope: null,
    ...overrides,
  };
}

function recentRuns(found: number, latest: Partial<ScanRunSummary> = {}): ScanRunSummary[] {
  const lastSlot = Date.parse("2026-12-10T18:00:00.000Z");
  const runs: ScanRunSummary[] = [];
  for (let i = 0; i < 19; i++) runs.push(cronRun(lastSlot - i * 6 * HOUR_MS, found, i === 0 ? { id: "run_ok", alertsSent: 2 } : {}));
  runs.splice(1, 0, {
    id: "run_manual_0941",
    trigger: "manual",
    triggeredBy: "alex.morgan@example.com",
    startedAt: "2026-12-10T14:41:00.000Z",
    finishedAt: "2026-12-10T14:41:05.000Z",
    status: "succeeded",
    // A scan from the Edge certificates page (decision 45).
    credentialsFound: Math.min(found, 37),
    alertsSent: 0,
    errorCount: 0,
    scope: "edge-certificates",
  });
  runs[0] = { ...runs[0], ...latest };
  return runs;
}

const MEMBERS = Array.from({ length: 52 }, (_, i) => {
  const first = ["avery", "blake", "casey", "drew", "emerson", "finley", "harper", "jamie", "kendall", "logan", "morgan", "parker", "quinn"][i % 13];
  return `${first}.${["lee", "patel", "garcia", "nguyen"][Math.floor(i / 13)]}@example.com`;
});

function source(partial: Partial<Source> & Pick<Source, "id" | "label" | "kind" | "secretName">): Source {
  return {
    origin: partial.secretName ? "config" : "dashboard",
    added: null,
    status: "ok",
    consecutiveFailures: 0,
    lastScannedAt: "2026-12-10T18:00:06.000Z",
    lastError: null,
    token: null,
    coverage: [],
    userEmail: null,
    ...partial,
    usage:
      partial.usage !== undefined
        ? partial.usage
        : partial.kind === "account"
          ? { ok: true, error: null, syncedThrough: "2026-12-10T18:00:00.000Z", partial: false }
          : null,
  };
}

function defaultSources(credentials: CredentialDetail[]): Source[] {
  const count = (type: string, scopeId: string) => credentials.filter((c) => c.type === type && c.scope.id === scopeId).length;
  const scannerToken = (name: string, scopeId: string) => {
    const c = credentials.find((x) => x.isScannerToken && x.name === name && x.scope.id === scopeId);
    return c ? { id: c.cloudflareId, status: "active", expiresAt: c.expiresAt, credentialId: c.id } : null;
  };
  return [
    source({
      id: "src_prod", label: "Acme - Production", kind: "account", secretName: "SCAN_TOKEN_PROD",
      token: scannerToken("credential-monitor-prod", PROD.id),
      coverage: [{ accountId: PROD.id, accountName: "Acme - Production", resources: [
        { type: "account_tokens", ok: true, count: count("account_token", PROD.id), error: null },
        { type: "service_tokens", ok: true, count: count("service_token", PROD.id), error: null },
        { type: "certificates", ok: true, count: count("certificate", PROD.id), zonesOk: 28, zonesTotal: 28, error: null },
      ] }],
    }),
    source({
      id: "src_staging", label: "Acme - Staging", kind: "account", secretName: "SCAN_TOKEN_STAGING",
      token: scannerToken("credential-monitor-staging", STAGING.id),
      coverage: [{ accountId: STAGING.id, accountName: "Acme - Staging", resources: [
        { type: "account_tokens", ok: true, count: count("account_token", STAGING.id), error: null },
        { type: "service_tokens", ok: true, count: count("service_token", STAGING.id), error: null },
        { type: "certificates", ok: true, count: count("certificate", STAGING.id), zonesOk: 6, zonesTotal: 6, error: null },
      ] }],
    }),
    source({
      id: "src_user_amorgan", label: "alex.morgan@example.com", kind: "user", secretName: "SCAN_TOKEN_USER_AMORGAN",
      userEmail: ALEX.label, token: scannerToken("credential-monitor-read", ALEX.id),
      coverage: [{ accountId: ALEX.id, accountName: ALEX.label ?? "", resources: [{ type: "user_tokens", ok: true, count: count("user_token", ALEX.id), error: null }] }],
    }),
    // Added on the Sources page (decision 56), so it has no Worker secret.
    source({
      id: "usr_SAMLEE0000000000", label: "sam.lee@example.com", kind: "user", secretName: null,
      added: { by: "sam.lee@example.com", at: "2026-11-30T16:05:00.000Z" },
      userEmail: SAM.label, token: scannerToken("credential-monitor-read", SAM.id),
      coverage: [{ accountId: SAM.id, accountName: SAM.label ?? "", resources: [{ type: "user_tokens", ok: true, count: count("user_token", SAM.id), error: null }] }],
    }),
  ];
}

/** Decision 57: tokens in the audit logs that no source sees. Documentation IP ranges only. */
function defaultUnknownTokens(): SourcesResponse["unknownTokens"] {
  const prod = { id: PROD.id, name: PROD.label };
  const staging = { id: STAGING.id, name: STAGING.label };
  return {
    available: true,
    window: { start: hoursAgo(7 * 24 + 1), end: hoursAgo(1) },
    truncated: false,
    items: [
      { tokenId: hexId(701), name: "sam-ci-preview", kind: "user", ownerEmail: "sam.lee@example.com", ownerCovered: true, accounts: [staging],
        requests: 5, lastUsedAt: hoursAgo(1.5), last: { ip: "198.51.100.40", network: "external", client: "curl" } },
      { tokenId: hexId(702), name: "jordan-laptop-terraform", kind: "user", ownerEmail: "jordan.kim@example.com", ownerCovered: false, accounts: [prod],
        requests: 214, lastUsedAt: hoursAgo(2), last: { ip: "198.51.100.23", network: "external", client: "Terraform" } },
      { tokenId: hexId(703), name: null, kind: "account", ownerEmail: null, ownerCovered: false, accounts: [staging],
        requests: 1180, lastUsedAt: hoursAgo(5), last: { ip: "192.0.2.10", network: "external", client: "Go" } },
      { tokenId: hexId(704), name: "riley-wrangler", kind: "user", ownerEmail: "riley.chen@example.com", ownerCovered: false, accounts: [prod, staging],
        requests: 37, lastUsedAt: hoursAgo(26), last: { ip: "203.0.113.54", network: "external", client: "Wrangler" } },
    ],
  };
}

const NO_AUDIT_LOGS: SourcesResponse["unknownTokens"] = { available: false, window: null, items: [], truncated: false };

/** Decision 61: the API's view of a stored app, with findings worked out the same way. */
function oauthApp(settings: ManagedOAuthAppSettings, account: Scope): ManagedOAuthApp {
  return { ...settings, account: { id: account.id, name: account.label ?? account.id }, findings: oauthFindings(settings), cloudflareUrl: accessAppUrl(account.id, settings.appId) };
}

/** Access applications with managed OAuth: one long grant, one long access token, and one as recommended. */
function defaultManagedOAuth(): ManagedOAuthSummary {
  return {
    checked: true,
    available: true,
    unreadableAccounts: [],
    apps: [
      oauthApp({ appId: uuid(951), name: "Acme CLI gateway", type: "self_hosted", domain: "cli.acme.example", grantDuration: "730h", accessTokenLifetime: "15m",
        clientRegistration: { anyLocalhost: true, anyLoopback: true, allowedUris: [] }, deviceAuthorization: false }, PROD),
      oauthApp({ appId: uuid(952), name: "Internal wiki", type: "self_hosted", domain: "wiki.acme.example", grantDuration: null, accessTokenLifetime: "1h",
        clientRegistration: null, deviceAuthorization: false }, STAGING),
      oauthApp({ appId: uuid(953), name: "Docs MCP server", type: "mcp", domain: "mcp.acme.example", grantDuration: "168h", accessTokenLifetime: "5m",
        clientRegistration: { anyLocalhost: false, anyLoopback: false, allowedUris: ["https://playground.ai.cloudflare.com/*", "cursor://anysphere.cursor-mcp/oauth/callback"] },
        deviceAuthorization: true }, PROD),
    ],
  };
}

const OAUTH_NOT_CHECKED: ManagedOAuthSummary = { checked: false, available: false, apps: [], unreadableAccounts: [] };

const OAUTH_WINDOW = { start: new Date(FIXTURE_NOW - 7 * 24 * HOUR_MS - HOUR_MS).toISOString(), end: new Date(FIXTURE_NOW - HOUR_MS).toISOString() };

/** Decision 63: no account source can read its audit logs. */
function noSignIns(): OAuthSignIns {
  return {
    checked: true,
    available: false,
    window: null,
    accounts: ACCOUNTS.map((a) => ({ id: a.id, name: a.label, state: "no_permission" as const, error: "HTTP 403 Forbidden" })),
    people: [],
    truncated: false,
  };
}

/** Decision 63: no scan has tried to read the audit logs yet (a new deployment). */
function signInsNotChecked(): OAuthSignIns {
  return {
    checked: false,
    available: false,
    window: null,
    accounts: ACCOUNTS.map((a) => ({ id: a.id, name: a.label, state: "not_read" as const, error: null })),
    people: [],
    truncated: false,
  };
}

/** Decision 63: three people used OAuth in the last 7 days: one with changes in both accounts, one without an email. */
function defaultSignIns(): OAuthSignIns {
  const prod = { id: PROD.id, name: PROD.label };
  const staging = { id: STAGING.id, name: STAGING.label };
  const change = (hours: number, account: Scope, action: string, method: string, path: string, client = "cf CLI 1.1.0", status = 200) => ({
    at: hoursAgo(hours), accountId: account.id, action, method, path: `/accounts/${account.id}${path}`, status, client, ip: "203.0.113.10",
  });
  return {
    checked: true,
    available: true,
    window: OAUTH_WINDOW,
    accounts: [
      { ...prod, state: "read", error: null },
      { ...staging, state: "read", error: null },
    ],
    people: [
      {
        userId: hexId(1201), email: "alex.morgan@example.com", requests: 211, changes: 37, errors: 2, lastSeenAt: hoursAgo(1),
        clients: [
          { client: "cf CLI 1.1.0", requests: 148, lastSeenAt: hoursAgo(1) },
          { client: "Wrangler 4.130.0", requests: 63, lastSeenAt: hoursAgo(30) },
        ],
        accounts: [prod, staging],
        ips: [
          { ip: "203.0.113.10", network: "external", requests: 180, lastSeenAt: hoursAgo(1) },
          { ip: "198.51.100.4", network: "external", requests: 31, lastSeenAt: hoursAgo(30) },
        ],
        recentChanges: [
          change(1, PROD, "Create D1 Database", "POST", "/d1/database"),
          change(1, PROD, "Create Access application", "POST", "/access/apps"),
          change(2, PROD, "Update Worker Script", "PUT", "/workers/scripts/edge-router"),
          change(30, STAGING, "Delete Worker Script", "DELETE", "/workers/scripts/preview-api", "Wrangler 4.130.0"),
          change(31, STAGING, "Create Worker Script Secret", "PUT", "/workers/scripts/preview-api/secrets", "Wrangler 4.130.0", 403),
        ],
      },
      {
        userId: hexId(1202), email: "sam.lee@example.com", requests: 42, changes: 3, errors: 0, lastSeenAt: hoursAgo(20),
        clients: [{ client: "Wrangler 4.128.0", requests: 42, lastSeenAt: hoursAgo(20) }],
        accounts: [prod],
        ips: [{ ip: "192.0.2.44", network: "external", requests: 42, lastSeenAt: hoursAgo(20) }],
        recentChanges: [
          change(20, PROD, "Update Worker Script", "PUT", "/workers/scripts/docs-site", "Wrangler 4.128.0"),
          change(21, PROD, "Create Pages Deployment", "POST", "/pages/projects/docs/deployments", "Wrangler 4.128.0"),
          change(21, PROD, "Update KV Namespace Value", "PUT", "/storage/kv/namespaces/c0ffee/values/config", "Wrangler 4.128.0"),
        ],
      },
      {
        userId: hexId(1203), email: null, requests: 12, changes: 0, errors: 0, lastSeenAt: hoursAgo(70),
        clients: [{ client: "mcp-remote/0.1.29", requests: 12, lastSeenAt: hoursAgo(70) }],
        accounts: [staging],
        ips: [{ ip: "2001:db8::51", network: "external", requests: 12, lastSeenAt: hoursAgo(70) }],
        recentChanges: [],
      },
    ],
    truncated: false,
  };
}

/** The 401 hint from worker/scan/cloudflare.ts errorHint(). */
const invalidHint = (s: Source) =>
  s.secretName
    ? `The token is invalid or expired. Create a new token, then run npx wrangler secret put ${s.secretName} --name cf-token-expiration-notifier.`
    : "The token is invalid or expired. Create a new user API token, then select Replace token here.";

const PARTIAL_ERROR = {
  message: "HTTP 403 Forbidden on Account API tokens",
  httpStatus: 403,
  hint: "Add Account API Tokens Read to SCAN_TOKEN_STAGING.",
};

function runDetails(found: number): Record<string, ScanRunDetail> {
  const base = cronRun(Date.parse("2026-12-10T18:00:00.000Z"), found);
  const err = (i: number, resource: string, httpStatus: number, message: string, hint: string, scope = "Acme - Staging") => ({
    sourceId: i % 2 ? "src_prod" : "src_staging",
    sourceLabel: i % 2 ? "Acme - Production" : "Acme - Staging",
    scope,
    resource,
    httpStatus,
    message,
    hint,
    secretName: i % 2 ? "SCAN_TOKEN_PROD" : "SCAN_TOKEN_STAGING",
  });
  return {
    run_ok: { ...base, id: "run_ok", errors: [], errorsTruncated: false },
    run_partial: {
      ...base,
      id: "run_partial",
      status: "partial",
      errorCount: 1,
      errors: [err(0, "Account API tokens", 403, "HTTP 403 Forbidden", PARTIAL_ERROR.hint)],
      errorsTruncated: false,
    },
    run_big: {
      ...base,
      id: "run_big",
      status: "partial",
      errorCount: 250,
      errors: Array.from({ length: 200 }, (_, i) =>
        err(i, "Advanced certificates", 429, "HTTP 429 Too Many Requests", "Cloudflare rate-limited this scan. The next scan retries automatically.", `zone-${i}.region-${(i % 12) + 1}.acme.example`),
      ),
      errorsTruncated: true,
    },
  };
}

// ---------------------------------------------------------------- the world

export interface World {
  me: Me;
  status: StatusResponse;
  credentials: CredentialDetail[];
  truncated: boolean;
  /** Detail returned for any credential ID (detail-* fixtures), or "not_found". */
  detailOverride: CredentialDetail | "not_found" | null;
  alerts: AlertRow[];
  sources: SourcesResponse;
  /** Decision 63. */
  oauth: OAuthResponse;
  runs: Record<string, ScanRunDetail>;
  channels: Channel[];
  deletedChannels: { id: string; name: string }[];
  /** Scoped scans run in this session, per type page (decision 45). */
  scopedRuns: Record<string, ScanRunSummary>;
  settings: Settings;
  /** Decision 58. */
  emailDelivery: EmailDelivery;
}

const CLOUDFLARE_DELIVERY: EmailDelivery = {
  provider: "cloudflare",
  cloudflareAvailable: true,
  cloudflareFrom: "credential-alerts@acme.example",
  microsoft365: null,
  from: "credential-alerts@acme.example",
  updatedBy: null,
  updatedAt: null,
};

function counts(credentials: CredentialDetail[]): StatusResponse["counts"] {
  const listed = credentials.filter((c) => !c.removedAt);
  return {
    needsAction: listed.filter((c) => !c.muted && NEEDS_ACTION.has(c.status)).length,
    noExpiry: listed.filter((c) => !c.muted && c.status === "no_expiry").length,
    muted: listed.filter((c) => c.muted).length,
    all: listed.length,
  };
}

const LAST_RUN: ScanRunSummary = {
  id: "run_ok",
  trigger: "cron",
  triggeredBy: null,
  startedAt: "2026-12-10T18:00:00.000Z",
  finishedAt: "2026-12-10T18:00:06.000Z",
  status: "succeeded",
  credentialsFound: 214,
  alertsSent: 2,
  errorCount: 0,
  scope: null,
};

function settings(): Settings {
  return {
    thresholds: { ...DEFAULT_THRESHOLDS },
    sourceFailureAlerts: true,
    alertFrom: "credential-alerts@acme.example",
    updatedBy: "alex.morgan@example.com",
    updatedAt: "2026-12-09T16:20:00.000Z",
  };
}

export function typeCounts(credentials: CredentialDetail[]): StatusResponse["typeCounts"] {
  const counts: StatusResponse["typeCounts"] = {};
  for (const c of credentials) {
    if (c.removedAt) continue;
    const entry = counts[c.type] ?? { total: 0, needsAction: 0 };
    entry.total++;
    if (!c.muted && NEEDS_ACTION.has(c.status)) entry.needsAction++;
    counts[c.type] = entry;
  }
  return counts;
}

function baseWorld(credentials: CredentialDetail[], channels: Channel[]): World {
  const sources = defaultSources(credentials);
  const found = credentials.length;
  return {
    me: { ...ME },
    status: {
      now: iso(FIXTURE_NOW),
      lastRun: { ...LAST_RUN, credentialsFound: found },
      running: null,
      lastSuccessfulAt: LAST_RUN.finishedAt,
      nextScheduledAt: "2026-12-11T00:00:00.000Z",
      typeCounts: typeCounts(credentials),
      stale: false,
      // Filled in per request from lastRun and scopedRuns (fixtures/index.ts).
      pageRuns: {},
      failedSources: [],
      sourcesConfigured: sources.length,
      enabledChannels: channels.filter((c) => c.enabled).length,
      failedAlerts: 0,
      counts: counts(credentials),
      scopes: [...ACCOUNTS, ...USERS],
    },
    credentials,
    truncated: false,
    detailOverride: null,
    alerts: alertRows(credentials),
    sources: {
      sources,
      schedule: { cron: "0 */6 * * *", nextAt: "2026-12-11T00:00:00.000Z" },
      userCoverage: { available: true, totalMembers: 54, covered: USER_EMAILS, uncovered: MEMBERS, uncoveredTruncated: false, unreadableAccounts: [] },
      unknownTokens: defaultUnknownTokens(),
      recentRuns: recentRuns(found),
    },
    oauth: { signIns: defaultSignIns(), managedOAuth: defaultManagedOAuth() },
    runs: runDetails(found),
    channels,
    deletedChannels: [],
    scopedRuns: {},
    settings: settings(),
    emailDelivery: { ...CLOUDFLARE_DELIVERY },
  };
}

function detailSpec(spec: Omit<CredentialSpec, "seed" | "alertChannels">, channels: Channel[], seed = 900): CredentialDetail {
  return buildCredential({ ...spec, seed, alertChannels: channels });
}

function emptied(world: World, sourcesConfigured: number): World {
  return {
    ...world,
    credentials: [],
    alerts: [],
    status: {
      ...world.status,
      lastRun: null,
      lastSuccessfulAt: null,
      counts: { needsAction: 0, noExpiry: 0, muted: 0, all: 0 },
      scopes: [],
      sourcesConfigured,
      enabledChannels: 0,
    },
    channels: [],
    sources: {
      ...world.sources,
      sources: sourcesConfigured ? world.sources.sources.slice(0, sourcesConfigured).map((s) => ({ ...s, status: "never_scanned", lastScannedAt: null, token: null, coverage: [] })) : [],
      recentRuns: [],
      userCoverage: { available: false, totalMembers: 0, covered: [], uncovered: [], uncoveredTruncated: false, unreadableAccounts: [] },
      unknownTokens: NO_AUDIT_LOGS,
    },
    oauth: { signIns: signInsNotChecked(), managedOAuth: OAUTH_NOT_CHECKED },
  };
}

export function buildWorld(name: FixtureName): World {
  const channels = defaultChannels();
  if (name === "large") return largeWorld();
  if (name === "truncated") return truncatedWorld(channels);
  if (name === "all-clear") return allClearWorld(channels);

  const world = baseWorld(defaultSpecs(channels).map(buildCredential), channels);
  const staging = world.sources.sources[1];

  switch (name) {
    case "empty":
      return emptied(world, 2);
    case "empty-no-sources":
      return emptied(world, 0);
    case "empty-scanned": {
      const w = emptied(world, 2);
      return { ...w, status: { ...w.status, lastRun: { ...LAST_RUN, credentialsFound: 0 }, lastSuccessfulAt: LAST_RUN.finishedAt, scopes: ACCOUNTS },
        sources: { ...w.sources, recentRuns: recentRuns(0) } };
    }
    case "partial": {
      world.credentials = world.credentials.map((c) =>
        c.type === "account_token" && c.scope.id === STAGING.id
          ? { ...c, notRefreshed: true, lastSeenAt: hoursAgo(13), notRefreshedReason: { sourceLabel: "Acme - Staging", error: "HTTP 403 Forbidden on Account API tokens", at: "2026-12-10T18:00:06.000Z" } }
          : c,
      );
      world.status = { ...world.status, lastRun: { ...(world.status.lastRun ?? LAST_RUN), id: "run_partial", status: "partial", errorCount: 1 },
        failedSources: [{ id: "src_staging", label: "Acme - Staging", error: PARTIAL_ERROR.message }] };
      world.sources.sources[1] = {
        ...staging, status: "partial", consecutiveFailures: 2, lastError: PARTIAL_ERROR,
        coverage: [{ ...staging.coverage[0], resources: staging.coverage[0].resources.map((r) => r.type === "account_tokens" ? { ...r, ok: false, count: null, error: "HTTP 403 Forbidden" } : r) }],
      };
      world.sources.recentRuns = recentRuns(world.credentials.length, { id: "run_partial", status: "partial", errorCount: 1 });
      world.alerts = [sourceAlert("alr_src_staging", "src_staging", "Acme - Staging", "2026-12-10T18:00:07.000Z", "sent", channels), ...world.alerts];
      return world;
    }
    case "scan-failed": {
      world.credentials = world.credentials.map((c) => ({ ...c, notRefreshed: true, lastSeenAt: "2026-12-10T12:00:05.000Z",
        notRefreshedReason: { sourceLabel: c.scope.label ?? "", error: "HTTP 401 Unauthorized", at: "2026-12-10T18:00:03.000Z" } }));
      world.status = { ...world.status, lastRun: { ...(world.status.lastRun ?? LAST_RUN), id: "run_failed", status: "failed", credentialsFound: 0, errorCount: 4 },
        lastSuccessfulAt: "2026-12-10T12:00:05.000Z",
        failedSources: world.sources.sources.map((s) => ({ id: s.id, label: s.label, error: "HTTP 401 Unauthorized" })) };
      world.sources.sources = world.sources.sources.map((s) => ({ ...s, status: "failing", consecutiveFailures: 1,
        lastError: { message: "HTTP 401 Unauthorized", httpStatus: 401, hint: invalidHint(s) } }));
      world.sources.recentRuns = recentRuns(0, { id: "run_failed", status: "failed", errorCount: 4, credentialsFound: 0 });
      return world;
    }
    case "never-succeeded": {
      const w = emptied(world, 2);
      const failed = { ...LAST_RUN, id: "run_failed", status: "failed" as const, credentialsFound: 0, errorCount: 2 };
      return { ...w, status: { ...w.status, lastRun: failed,
        failedSources: ACCOUNTS.map((a) => ({ id: `src_${a.id}`, label: a.label ?? "", error: "HTTP 401 Unauthorized" })) },
        sources: { ...w.sources, sources: w.sources.sources.map((s) => ({ ...s, status: "failing", consecutiveFailures: 3, lastScannedAt: failed.finishedAt,
          lastError: { message: "HTTP 401 Unauthorized", httpStatus: 401, hint: invalidHint(s) } })),
          recentRuns: [failed, { ...failed, id: "run_failed_2", startedAt: "2026-12-10T12:00:00.000Z", finishedAt: "2026-12-10T12:00:03.000Z" },
            { ...failed, id: "run_failed_3", startedAt: "2026-12-10T06:00:00.000Z", finishedAt: "2026-12-10T06:00:03.000Z" }] } };
    }
    case "stale": {
      const lastRun = { ...LAST_RUN, id: "run_stale", trigger: "manual" as const, triggeredBy: ME.email, startedAt: hoursAgo(14), finishedAt: iso(FIXTURE_NOW - 14 * HOUR_MS + 7_000) };
      world.status = { ...world.status, lastRun, lastSuccessfulAt: lastRun.finishedAt, stale: true };
      world.sources.recentRuns = [lastRun, ...world.sources.recentRuns.slice(3)];
      return world;
    }
    case "scan-running": {
      const running: ScanRunSummary = { id: "run_running", trigger: "manual", triggeredBy: ME.email, startedAt: iso(FIXTURE_NOW - 12_000),
        finishedAt: null, status: "running", credentialsFound: null, alertsSent: null, errorCount: 0, scope: null };
      world.status = { ...world.status, running };
      world.sources.recentRuns = [running, ...world.sources.recentRuns];
      return world;
    }
    case "no-channels":
      world.channels = world.channels.map((c) => ({ ...c, enabled: false }));
      world.status.enabledChannels = 0;
      return world;
    case "viewer":
      world.me.role = "viewer";
      return world;
    case "alerts-failed": {
      const failedAt = "2026-12-10T18:00:08.000Z";
      const first = world.alerts.find((a) => a.subject.kind === "credential");
      if (first) {
        first.status = "partial";
        first.deliveries = first.deliveries.map((d) => d.channelId === "chn_webhook" ? { ...d, status: "failed", error: "HTTP 401 Unauthorized", attempts: 2 } : d);
        first.nextRetryAt = "2026-12-11T00:00:00.000Z";
      }
      const src = sourceAlert("alr_src_staging", "src_staging", "Acme - Staging", failedAt, "failed", [channels[0]]);
      src.deliveries[0] = { ...src.deliveries[0], status: "failed", error: "Email Service: E_SENDER_NOT_VERIFIED", attempts: 3 };
      world.alerts = [src, ...world.alerts];
      world.status.failedAlerts = 2;
      world.channels[1] = { ...world.channels[1], lastDelivery: { status: "failed", at: failedAt, error: "HTTP 401 Unauthorized", test: false } };
      return world;
    }
    case "notifications-failing":
      world.channels[1] = { ...world.channels[1], lastDelivery: { status: "failed", at: "2026-12-10T17:00:08.000Z", error: "HTTP 401 Unauthorized", test: false } };
      return world;
    case "notifications-no-sender":
      world.settings.alertFrom = null;
      world.emailDelivery = { ...world.emailDelivery, cloudflareFrom: null, from: null };
      return world;
    case "notifications-m365":
      // Decision 58: Microsoft 365 set up, client secret expiring in 20 days.
      world.emailDelivery = {
        ...world.emailDelivery,
        provider: "microsoft365",
        microsoft365: {
          cloud: "global",
          tenantId: "11111111-2222-3333-4444-555555555555",
          clientId: "66666666-7777-8888-9999-000000000000",
          sender: "credential-alerts@acme.example",
          hasClientSecret: true,
          secretExpiresAt: iso(FIXTURE_NOW + 20 * 24 * HOUR_MS).slice(0, 10),
        },
        from: "credential-alerts@acme.example",
        updatedBy: "alex.morgan@example.com",
        updatedAt: "2026-12-01T15:30:00.000Z",
      };
      return world;
    case "notifications-no-email-binding":
      // A deployment without the Email Service binding, before Microsoft 365 is set up.
      world.settings.alertFrom = null;
      world.emailDelivery = { ...world.emailDelivery, provider: "microsoft365", cloudflareAvailable: false, cloudflareFrom: null, from: null };
      return world;
    case "notifications-one-channel":
      world.channels[1] = { ...world.channels[1], enabled: false };
      world.status.enabledChannels = 1;
      return world;
    case "sources-missing-secret":
      world.sources.sources.push(source({ id: "src_user_jkim", label: "jordan.kim@example.com", kind: "user", secretName: "SCAN_TOKEN_USER_JKIM",
        status: "missing_secret", lastScannedAt: null, userEmail: "jordan.kim@example.com",
        lastError: { message: "Secret SCAN_TOKEN_USER_JKIM isn't set", httpStatus: null, hint: "Run npx wrangler secret put SCAN_TOKEN_USER_JKIM --name cf-token-expiration-notifier." } }));
      world.status.sourcesConfigured = 5;
      world.status.failedSources = [{ id: "src_user_jkim", label: "jordan.kim@example.com", error: "Secret SCAN_TOKEN_USER_JKIM isn't set" }];
      return world;
    case "sources-no-members":
      world.sources.userCoverage = { available: false, totalMembers: 0, covered: USER_EMAILS, uncovered: [], uncoveredTruncated: false, unreadableAccounts: [] };
      return world;
    case "sources-partial-members":
      world.sources.userCoverage = { ...world.sources.userCoverage, totalMembers: 31, uncovered: MEMBERS.slice(0, 29), unreadableAccounts: ["Acme - Staging"] };
      return world;
    case "sources-no-audit-logs":
      world.sources.unknownTokens = NO_AUDIT_LOGS;
      world.oauth.signIns = noSignIns();
      world.sources.sources = world.sources.sources.map((s) => (s.kind === "account" ? { ...s, usage: { ok: false, error: "HTTP 403 Forbidden", syncedThrough: null, partial: false } } : s));
      return world;
    case "sources-all-monitored":
      world.sources.unknownTokens = { ...world.sources.unknownTokens, items: [] };
      return world;
    case "oauth-apps-none":
      world.oauth.managedOAuth = { ...world.oauth.managedOAuth, apps: [] };
      return world;
    case "oauth-apps-unreadable":
      world.oauth.managedOAuth = { checked: true, available: false, apps: [], unreadableAccounts: ["Acme - Production", "Acme - Staging"] };
      return world;
    case "oauth-apps-partial":
      world.oauth.managedOAuth = {
        ...world.oauth.managedOAuth,
        apps: world.oauth.managedOAuth.apps.filter((a) => a.account.id === PROD.id),
        unreadableAccounts: ["Acme - Staging"],
      };
      return world;
    case "oauth-signins-none":
      world.oauth.signIns = { ...world.oauth.signIns, people: [] };
      return world;
    case "oauth-signins-unavailable":
      world.oauth.signIns = noSignIns();
      return world;
    case "oauth-signins-partial":
      world.oauth.signIns = {
        ...world.oauth.signIns,
        accounts: world.oauth.signIns.accounts.map((a) => (a.id === STAGING.id ? { ...a, state: "no_permission" as const, error: "HTTP 403 Forbidden" } : a)),
        people: world.oauth.signIns.people.filter((p) => p.accounts.some((a) => a.id === PROD.id)).map((p) => ({ ...p, accounts: p.accounts.filter((a) => a.id === PROD.id) })),
      };
      return world;
    case "oauth-signins-one":
      // Decision 68: one person, like the lab, so the sign-ins card's width can be checked against the managed OAuth table.
      world.oauth.signIns = { ...world.oauth.signIns, people: world.oauth.signIns.people.slice(0, 1) };
      return world;
    case "sources-viewer-uncovered":
      // A viewer without a user token: the "Your user API tokens aren't monitored" banner and "Add your token".
      world.me = { email: "jordan.kim@example.com", role: "viewer" };
      return world;
    case "sources-token-failing": {
      // A dashboard token that lost API Tokens Read (decision 56 hint).
      const index = world.sources.sources.findIndex((s) => s.origin === "dashboard");
      const sam = world.sources.sources[index];
      world.sources.sources[index] = {
        ...sam, status: "failing", consecutiveFailures: 2,
        lastError: { message: "HTTP 403 Forbidden (code 9109: Unauthorized to access requested resource)", httpStatus: 403,
          hint: "Edit the token in My Profile > API Tokens and set API Tokens to Read in its User policy, then select Continue to summary and Update token. The token value doesn't change. Then select Scan now." },
        coverage: [{ ...sam.coverage[0], resources: [{ type: "user_tokens", ok: false, count: null, error: "HTTP 403 Forbidden" }] }],
      };
      world.status.failedSources = [{ id: sam.id, label: sam.label, error: "HTTP 403 Forbidden (code 9109: Unauthorized to access requested resource)" }];
      return world;
    }
    default:
      break;
  }

  // Detail fixtures: the list is `default`; every detail URL shows this credential.
  const detail = detailFixture(name, channels);
  if (detail) world.detailOverride = detail;
  return world;
}

function detailFixture(name: FixtureName, channels: Channel[]): CredentialDetail | "not_found" | null {
  switch (name) {
    case "detail-user-token":
      return detailSpec({ type: "user_token", name: "wrangler-local-dev", scope: ALEX, days: 12, lastUsedHoursAgo: 20 }, channels);
    case "detail-service-token":
      return detailSpec({ type: "service_token", name: "build-agent-production", scope: PROD, accountId: PROD.id, days: 21, lastUsedHoursAgo: 3,
        duration: "8760h", tags: { environment: "production", team: "platform" } }, channels);
    case "detail-certificate":
      return detailSpec({ type: "certificate", name: "docs.acme.example", scope: PROD, accountId: PROD.id, zone: "docs.acme.example", days: 64,
        hosts: ["docs.acme.example", "www.docs.acme.example", "api.docs.acme.example", "cdn.docs.acme.example"] }, channels);
    case "detail-expired":
      return detailSpec({ type: "account_token", name: "terraform-staging", scope: STAGING, accountId: STAGING.id, days: -3, lastUsedHoursAgo: 41 * 24,
        owner: "jordan.kim@example.com" }, channels);
    case "detail-leaked":
      return detailSpec({ type: "service_token", name: "ci-deploy-github", scope: STAGING, accountId: STAGING.id, days: 61, lastUsedHoursAgo: 2,
        leak: { hoursAgo: 2, reporter: "github", url: "https://github.com/acme/deploy-tools/blob/main/.env.example" } }, channels);
    case "detail-cert-failing":
      return detailSpec({ type: "certificate", name: "shop.acme.example", scope: PROD, accountId: PROD.id, zone: "shop.acme.example", days: 19,
        packStatus: "validation_timed_out", validationErrors: ["SERVFAIL looking up CAA for shop.acme.example"] }, channels);
    case "detail-cert-never-issued":
      return detailSpec({ type: "certificate", name: "beta.labs.acme.example", scope: PROD, accountId: PROD.id, zone: "labs.acme.example", days: null,
        packStatus: "validation_timed_out", hosts: ["beta.labs.acme.example"] }, channels);
    case "detail-cert-covered":
      return detailSpec({ type: "certificate", name: "www.status.acme.example", scope: PROD, accountId: PROD.id, zone: "status.acme.example", days: null,
        packStatus: "validation_timed_out", hosts: ["www.status.acme.example"], coveredBy: { ...COVERING_STATUS, credentialId: null } }, channels);
    case "detail-renewing":
      return detailSpec({ type: "certificate", name: "media.acme.example", scope: PROD, accountId: PROD.id, zone: "media.acme.example", days: 22 }, channels);
    case "detail-no-expiry":
      return detailSpec({ type: "account_token", name: "dns-sync-ops", scope: PROD, accountId: PROD.id, days: null, lastUsedHoursAgo: 5, owner: null }, channels);
    case "detail-disabled":
      return detailSpec({ type: "user_token", name: "old-laptop", scope: SAM, days: 140, lastUsedHoursAgo: 200 * 24, disabled: true }, channels);
    case "detail-muted": {
      const detail = detailSpec({ type: "account_token", name: "terraform-staging", scope: STAGING, accountId: STAGING.id, days: -3, lastUsedHoursAgo: 41 * 24,
        owner: "jordan.kim@example.com" }, channels);
      const alerts = detail.alerts.slice(0, 2);
      if (alerts[1]) {
        alerts[1] = { ...alerts[1], status: "partial",
          deliveries: alerts[1].deliveries.map((d) => d.channelId === "chn_webhook" ? { ...d, status: "failed", error: "HTTP 401 Unauthorized" } : d) };
      }
      return { ...detail, muted: true, mute: { ...mute("unused", "Replaced by terraform-staging-2.", 1, "jordan.kim@example.com"), until: null },
        alerts, alertsTotal: alerts.length, nextAlert: null };
    }
    case "detail-removed":
      return detailSpec({ type: "account_token", name: "migration-helper", scope: PROD, accountId: PROD.id, days: 40, lastUsedHoursAgo: 900, removedDaysAgo: 5 }, channels);
    case "detail-source-removed":
      return detailSpec({ type: "account_token", name: "ci-deploy-staging", scope: STAGING, accountId: STAGING.id, days: 40, lastUsedHoursAgo: 30,
        removedDaysAgo: 2, sourceRemoved: true }, channels);
    case "detail-not-refreshed":
      return detailSpec({ type: "account_token", name: "cache-purge-staging", scope: STAGING, accountId: STAGING.id, days: 80, lastUsedHoursAgo: 9,
        notRefreshed: { sourceLabel: "Acme - Staging", error: "HTTP 403 Forbidden on Account API tokens", hoursAgo: 8 } }, channels);
    case "detail-not-found":
      return "not_found";
    default:
      return null;
  }
}

function sourceAlert(id: string, sourceId: string, label: string, at: string, status: AlertRow["status"], channels: Channel[]): AlertRow {
  return {
    id,
    createdAt: at,
    kind: "source_failing",
    thresholdDays: null,
    status,
    skipReason: null,
    supersededBy: null,
    deliveries: channels.map((c) => ({ channelId: c.id, channelName: c.name, channelDeleted: false, status: "sent", error: null, attemptedAt: at, attempts: 1 })),
    nextRetryAt: status === "failed" ? "2026-12-11T00:00:00.000Z" : null,
    subject: { kind: "source", id: sourceId, label },
    expiresAt: null,
  };
}

function allClearWorld(channels: Channel[]): World {
  const next = rng(99);
  const specs: CredentialSpec[] = Array.from({ length: 120 }, (_, i) => ({
    seed: 5000 + i,
    type: i % 4 === 3 ? "certificate" : i % 4 === 2 ? "service_token" : "account_token",
    name: i === 0 ? "careers.acme.example" : `${TOKEN_WORDS[i % TOKEN_WORDS.length]}-${i}`,
    scope: i % 2 ? STAGING : PROD,
    accountId: i % 2 ? STAGING.id : PROD.id,
    zone: i % 4 === 3 ? `zone-${i}.acme.example` : undefined,
    days: i === 0 ? 34 : 40 + Math.floor(next() * 300),
    lastUsedHoursAgo: Math.round(next() * 500),
    alertChannels: channels,
  }));
  specs[0].type = "certificate";
  specs[0].zone = "careers.acme.example";
  return baseWorld(specs.map(buildCredential), channels);
}

function truncatedWorld(channels: Channel[]): World {
  const next = rng(5);
  const credentials = Array.from({ length: 5000 }, (_, i) =>
    buildCredential({ seed: 20_000 + i, type: i % 3 === 0 ? "service_token" : "account_token", name: `${TOKEN_WORDS[i % TOKEN_WORDS.length]}-${i}`,
      scope: i % 2 ? STAGING : PROD, accountId: i % 2 ? STAGING.id : PROD.id,
      days: i % 120 === 0 ? 5 + (i % 20) : i % 7 === 0 ? null : 40 + Math.floor(next() * 300), lastUsedHoursAgo: Math.round(next() * 900) }),
  );
  const world = baseWorld(credentials, channels);
  world.truncated = true;
  world.status.counts = { ...counts(credentials), all: 5612 };
  return world;
}

function largeWorld(): World {
  const channels: Channel[] = Array.from({ length: 20 }, (_, i) => ({
    id: i === 0 ? "chn_email" : i === 1 ? "chn_webhook" : `chn_${i}`,
    name: i === 0 ? "Security operations center email distribution list for all regions" : `Regional channel ${i + 1}`,
    type: i % 3 === 1 ? "webhook" : "email",
    enabled: true,
    recipients: i % 3 === 1 ? undefined : Array.from({ length: i === 0 ? 20 : 2 }, (_, r) => `responder.${r + 1}@acme.example`),
    webhook: i % 3 === 1 ? { urlDisplay: `https://hooks-${i}.acme.example/…`, authHeaderName: null, hasAuthHeader: false, hasSigningSecret: true } : undefined,
    lastDelivery: { status: "sent", at: "2026-12-10T18:00:08.000Z", error: null, test: false },
    updatedBy: "alex.morgan@example.com",
    updatedAt: "2026-11-20T15:12:00.000Z",
  }));
  const credentials = largeSpecs(channels.slice(0, 5)).map(buildCredential);
  const world = baseWorld(credentials, channels);
  world.me.email = "alexandria.montgomery-fitzgerald.security-operations@example.com";
  world.status.failedAlerts = 140;
  world.status.counts = counts(credentials);
  world.status.scopes = [
    ...Array.from({ length: 12 }, (_, i): Scope => ({ kind: "account", id: accountId(i + 1), label: `Acme - Regional operations account ${i + 1}` })),
    ...Array.from({ length: 6 }, (_, i): Scope => ({ kind: "user", id: `usr_large_${i + 1}`, label: `security.engineer.${i + 1}@example.com` })),
  ];
  const failing = Array.from({ length: 15 }, (_, i) => ({ id: `src_large_${i + 1}`, label: `Acme - Regional operations account ${i + 1}`, error: "HTTP 403 Forbidden" }));
  world.status.failedSources = failing;
  world.sources.sources = Array.from({ length: 15 }, (_, i) =>
    source({ id: `src_large_${i + 1}`, label: i < 12 ? `Acme - Regional operations account ${i + 1}` : `security.engineer.${i - 11}@example.com`,
      kind: i < 12 ? "account" : "user", secretName: `SCAN_TOKEN_REGION_${i + 1}`, status: "partial", consecutiveFailures: 1 + (i % 3),
      lastError: { message: "HTTP 403 Forbidden on Advanced certificates (3 zones)", httpStatus: 403, hint: `Add SSL and Certificates Read to SCAN_TOKEN_REGION_${i + 1}.` },
      coverage: [{ accountId: accountId(i + 1), accountName: `Acme - Regional operations account ${i + 1}`, resources: [
        { type: "account_tokens", ok: true, count: 20 + i, error: null },
        { type: "service_tokens", ok: true, count: 10 + i, error: null },
        { type: "certificates", ok: false, count: 40, zonesOk: 37, zonesTotal: 40, error: "HTTP 403 Forbidden" },
      ] }] }));
  world.sources.unknownTokens = {
    ...world.sources.unknownTokens,
    items: Array.from({ length: 60 }, (_, i) => ({
      tokenId: hexId(800 + i),
      name: i % 7 === 3 ? null : `regional-automation-pipeline-${i + 1}-with-a-long-descriptive-name`,
      kind: i % 7 === 3 ? ("account" as const) : ("user" as const),
      ownerEmail: i % 7 === 3 ? null : `member.${i + 1}.${hexId(i, 4)}@example.com`,
      ownerCovered: i % 11 === 0,
      accounts: Array.from({ length: 1 + (i % 3) }, (_, a) => ({ id: accountId(a + 1), name: `Acme - Regional operations account ${a + 1}` })),
      requests: 10_000 - i * 150,
      lastUsedAt: hoursAgo(1 + i * 2),
      last: { ip: `2001:db8:${i.toString(16)}::${(i + 1).toString(16)}`, network: "external" as const, client: i % 2 ? "Terraform" : "Wrangler" },
    })),
  };
  // Decision 61: long names, domains, and redirect URIs wrap; apps with a finding come first, as the API sorts them.
  world.oauth.managedOAuth = {
    checked: true,
    available: true,
    unreadableAccounts: ["Acme - Regional operations account 12"],
    apps: Array.from({ length: 8 }, (_, i) =>
      oauthApp(
        {
          appId: uuid(960 + i),
          name: `Regional operations internal tooling gateway ${i + 1} for automation clients`,
          type: i % 3 === 0 ? "mcp_portal" : "self_hosted",
          domain: `regional-operations-tooling-${i + 1}.internal-services.acme.example/api/v2`,
          grantDuration: i % 2 ? "2160h" : "336h",
          accessTokenLifetime: i % 4 === 1 ? "2h45m" : "10m",
          clientRegistration: i % 3
            ? { anyLocalhost: true, anyLoopback: i % 2 === 0, allowedUris: [`https://regional-operations-tooling-${i + 1}.internal-services.acme.example/oauth/callback/*`] }
            : null,
          deviceAuthorization: i % 5 === 0,
        },
        { kind: "account", id: accountId(i + 1), label: `Acme - Regional operations account ${i + 1}` },
      ),
    ).sort((a, b) => Number(b.findings.length > 0) - Number(a.findings.length > 0) || a.name.localeCompare(b.name)),
  };
  // Decision 63: many people, long emails and client names, several accounts and IP addresses each.
  world.oauth.signIns = {
    checked: true,
    available: true,
    window: OAUTH_WINDOW,
    accounts: Array.from({ length: 12 }, (_, a) => ({
      id: accountId(a + 1),
      name: `Acme - Regional operations account ${a + 1}`,
      state: a === 11 ? ("no_permission" as const) : ("read" as const),
      error: a === 11 ? "HTTP 403 Forbidden" : null,
    })),
    people: Array.from({ length: 40 }, (_, i) => ({
      userId: hexId(1300 + i),
      email: i % 9 === 4 ? null : `regional.platform.engineer.${i + 1}.${hexId(i, 4)}@example.com`,
      requests: 9_000 - i * 200,
      changes: i % 4 === 0 ? 0 : 400 - i * 9,
      errors: i % 5,
      lastSeenAt: hoursAgo(1 + i * 4),
      clients: [
        { client: "cf CLI 1.1.0", requests: 6_000 - i * 100, lastSeenAt: hoursAgo(1 + i * 4) },
        { client: "Wrangler 4.130.0", requests: 3_000 - i * 100, lastSeenAt: hoursAgo(2 + i * 4) },
        ...(i % 3 === 0 ? [{ client: "mcp-remote/0.1.29 (regional-operations-assistant; automation profile)", requests: 50, lastSeenAt: hoursAgo(3 + i * 4) }] : []),
      ],
      accounts: Array.from({ length: 1 + (i % 4) }, (_, a) => ({ id: accountId(a + 1), name: `Acme - Regional operations account ${a + 1}` })),
      ips: Array.from({ length: 1 + (i % 6) }, (_, n) => ({ ip: `2001:db8:${i.toString(16)}::${(n + 1).toString(16)}`, network: "external" as const, requests: 100 - n, lastSeenAt: hoursAgo(1 + i * 4 + n) })),
      recentChanges: Array.from({ length: i % 4 === 0 ? 0 : 10 }, (_, n) => ({
        at: hoursAgo(1 + i * 4 + n),
        accountId: accountId(1 + (n % (1 + (i % 4)))),
        action: "Update Worker Script Settings for a regional operations automation service",
        method: "PATCH",
        path: `/accounts/${accountId(1)}/workers/scripts/regional-operations-automation-service-${n + 1}/script-settings`,
        status: n === 3 ? 403 : 200,
        client: "Wrangler 4.130.0",
        ip: `2001:db8:${i.toString(16)}::1`,
      })),
    })),
    truncated: false,
  };
  world.sources.userCoverage = {
    available: true,
    totalMembers: 500,
    covered: Array.from({ length: 20 }, (_, i) => `security.engineer.${i + 1}@example.com`),
    uncovered: Array.from({ length: 480 }, (_, i) => `member.${i + 1}.${hexId(i, 4)}@example.com`),
    uncoveredTruncated: false,
    unreadableAccounts: [],
  };
  const pad = world.alerts.length;
  for (let i = pad; i < 2000; i++) {
    const base = world.alerts[i % pad];
    world.alerts.push({ ...base, id: `${base.id}_dup${i}`, createdAt: iso(Date.parse(base.createdAt) - (i - pad + 1) * 6 * HOUR_MS) });
  }
  world.alerts[0] = { ...world.alerts[0], deliveries: channels.map((c) => ({ channelId: c.id, channelName: c.name, channelDeleted: false, status: "sent", error: null, attemptedAt: world.alerts[0].createdAt, attempts: 1 })) };
  return world;
}

export { toRow };
