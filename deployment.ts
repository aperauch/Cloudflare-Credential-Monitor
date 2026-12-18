// What makes one deployment different from another (decision 62): the account, hostname, Access application, D1
// database, people, email, and the accounts to scan. `npm run setup` writes them to deployment.json, and
// cloudflare.config.ts builds the Worker's bindings from them, so nobody edits TypeScript to deploy.

export const DEFAULT_WORKER_NAME = "cf-token-expiration-notifier";
export const DEFAULT_DATABASE_NAME = "credential-expiry-monitor";

export interface DeploymentSource {
  /** Stable source ID. `usr_` is reserved for user tokens added on the Sources page. */
  id: string;
  kind: "account" | "user";
  label?: string;
  /** Account sources: the account the token reads. */
  accountId?: string;
  /** The Worker secret that holds the token. */
  secret: string;
  /** The token's Cloudflare ID when `npm run setup` created it, so `npm run teardown` can delete it. */
  tokenId?: string;
}

export type EmailSettings =
  | { provider: "cloudflare"; from: string; fromName: string; allowedRecipients: string[] }
  /** Microsoft 365 is set up on Notifications after the deploy (decision 58), so nothing is needed here. */
  | { provider: "microsoft365" };

export interface Deployment {
  accountId: string;
  /** `fedramp-high` for an account in Cloudflare's FedRAMP High environment. */
  complianceRegion: "public" | "fedramp-high";
  workerName: string;
  /** The dashboard's hostname, on a zone in the account, for example notifier.example.gov. */
  hostname: string;
  database: { name: string; id: string };
  access: {
    /** `<team>.cloudflareaccess.com`: the Access JWT issuer. */
    teamDomain: string;
    /** The Access application's audience tag. */
    aud: string;
    /** The Access application `npm run setup` created, if it did; `npm run teardown` deletes only this one. */
    appId?: string;
    /** The Allow policy `npm run setup` created, if it did. */
    policyId?: string;
    /** Who the setup's Allow policy lets in: emails and `@domain` entries. */
    allow?: string[];
  };
  /** Permanent admins (ADMIN_EMAILS). */
  admins: string[];
  /** The first scan's "Alert email" channel (DEFAULT_ALERT_RECIPIENT). */
  alertRecipient: string;
  email: EmailSettings;
  sources: DeploymentSource[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter((v): v is string => v !== undefined) : []);

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;
// Cloudflare's naming rules. Checked because both are passed to cf, where a name starting with "-" would read as a flag.
const WORKER_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const DATABASE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const RESERVED_SECRETS = new Set(["CHANNEL_SECRET_KEY", "DEV_ACCESS_EMAIL"]);

export const isHostname = (value: string) => HOSTNAME.test(value);
export const isEmail = (value: string) => EMAIL.test(value);
export const isAccountId = (value: string) => ACCOUNT_ID.test(value);
export const isWorkerName = (value: string) => WORKER_NAME.test(value);
export const isDatabaseName = (value: string) => DATABASE_NAME.test(value);

/**
 * deployment.json, checked field by field. Every problem is listed at once, each saying what to fix, because this runs
 * whenever the config is loaded (deploys, `cf` commands, and the dev server).
 */
export function parseDeployment(raw: unknown, file = "deployment.json"): Deployment {
  const problems: string[] = [];
  const d = isRecord(raw) ? raw : {};
  const need = (value: string | undefined, what: string, valid: (v: string) => boolean = () => true): string => {
    if (value === undefined) problems.push(`${what} is missing`);
    else if (!valid(value)) problems.push(`${what} isn't valid: ${value}`);
    return value ?? "";
  };

  const accountId = need(text(d["accountId"]), "accountId", isAccountId);
  const complianceRegion = d["complianceRegion"] === "fedramp-high" ? "fedramp-high" : "public";
  const workerName = need(text(d["workerName"]) ?? DEFAULT_WORKER_NAME, "workerName", isWorkerName);
  const hostname = need(text(d["hostname"])?.toLowerCase(), "hostname", isHostname);

  const db = isRecord(d["database"]) ? d["database"] : {};
  const database = { name: need(text(db["name"]) ?? DEFAULT_DATABASE_NAME, "database.name", isDatabaseName), id: need(text(db["id"]), "database.id") };

  const a = isRecord(d["access"]) ? d["access"] : {};
  const appId = text(a["appId"]);
  const policyId = text(a["policyId"]);
  const allow = texts(a["allow"]);
  const access = {
    teamDomain: need(text(a["teamDomain"])?.toLowerCase(), "access.teamDomain", isHostname),
    aud: need(text(a["aud"]), "access.aud"),
    ...(appId ? { appId } : {}),
    ...(policyId ? { policyId } : {}),
    ...(allow.length ? { allow } : {}),
  };

  const admins = texts(d["admins"]).map((e) => e.toLowerCase());
  if (admins.length === 0) problems.push("admins needs at least one email address");
  for (const e of admins) if (!isEmail(e)) problems.push(`admins has an invalid address: ${e}`);
  const alertRecipient = need(text(d["alertRecipient"])?.toLowerCase(), "alertRecipient", isEmail);

  const e = isRecord(d["email"]) ? d["email"] : {};
  let email: EmailSettings;
  if (e["provider"] === "cloudflare") {
    const from = need(text(e["from"])?.toLowerCase(), "email.from", isEmail);
    const allowedRecipients = texts(e["allowedRecipients"]).map((r) => r.toLowerCase());
    if (allowedRecipients.length === 0) problems.push("email.allowedRecipients needs at least one address for Cloudflare Email Service");
    email = { provider: "cloudflare", from, fromName: text(e["fromName"]) ?? "Credential expiry monitor", allowedRecipients };
  } else if (e["provider"] === "microsoft365") {
    email = { provider: "microsoft365" };
  } else {
    problems.push('email.provider must be "cloudflare" or "microsoft365"');
    email = { provider: "microsoft365" };
  }

  const sources: DeploymentSource[] = [];
  const seen = new Set<string>();
  for (const [i, item] of (Array.isArray(d["sources"]) ? d["sources"] : []).entries()) {
    const s = isRecord(item) ? item : {};
    const id = text(s["id"]);
    const secret = text(s["secret"]);
    const kind = s["kind"] === "user" ? "user" : "account";
    const sourceAccount = text(s["accountId"]);
    const label = text(s["label"]);
    const tokenId = text(s["tokenId"]);
    if (!id || id.startsWith("usr_")) problems.push(`sources[${i}].id is missing or starts with usr_ (reserved)`);
    if (!secret || !SECRET_NAME.test(secret) || RESERVED_SECRETS.has(secret)) problems.push(`sources[${i}].secret must be an upper-case Worker secret name such as SCAN_TOKEN_PROD`);
    if (kind === "account" && (!sourceAccount || !isAccountId(sourceAccount))) problems.push(`sources[${i}].accountId must be a 32-character account ID`);
    if (id && seen.has(id)) problems.push(`sources[${i}].id ${id} is used twice`);
    if (secret && seen.has(`secret:${secret}`)) problems.push(`sources[${i}].secret ${secret} is used twice`);
    if (id) seen.add(id);
    if (secret) seen.add(`secret:${secret}`);
    sources.push({
      id: id ?? "",
      kind,
      secret: secret ?? "",
      ...(label ? { label } : {}),
      ...(sourceAccount ? { accountId: sourceAccount } : {}),
      ...(tokenId ? { tokenId } : {}),
    });
  }
  if (sources.length === 0) problems.push("sources needs at least one account to scan");

  if (problems.length) {
    throw new Error(`${file} isn't complete. Run npm run setup, or fix these:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  return { accountId, complianceRegion, workerName, hostname, database, access, admins, alertRecipient, email, sources };
}

/** The SCAN_SOURCES binding: what the scanner needs from each source (worker/lib.ts parseSources). */
export function scanSources(d: Deployment): { id: string; kind: "account" | "user"; label?: string; accountId?: string; secret: string }[] {
  return d.sources.map((s) => ({
    id: s.id,
    kind: s.kind,
    ...(s.label ? { label: s.label } : {}),
    ...(s.accountId ? { accountId: s.accountId } : {}),
    secret: s.secret,
  }));
}
