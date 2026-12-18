// npm run setup (decision 62): sets up the credential expiry monitor in a Cloudflare account and deploys it. It asks a
// few questions, creates what's missing (D1 database, Access application, scanning tokens, encryption key), writes
// deployment.json, applies migrations, deploys, and checks that the dashboard is behind Access. Safe to run again.
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns";
import { resolve4 } from "node:dns/promises";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { join } from "node:path";
import {
  DEFAULT_DATABASE_NAME,
  DEFAULT_WORKER_NAME,
  isAccountId,
  isDatabaseName,
  isEmail,
  isHostname,
  isWorkerName,
  parseDeployment,
  type Deployment,
  type DeploymentSource,
  type EmailSettings,
} from "../deployment.ts";
import {
  CfError,
  DEPLOYMENT_FILE,
  Prompter,
  ROOT,
  bold,
  cfJson,
  cfList,
  cfObject,
  cfRun,
  cleanup,
  dim,
  fail,
  info,
  isRecord,
  list,
  ok,
  privateDir,
  readDeploymentFile,
  step,
  warn,
  type CfOptions,
  type Region,
} from "./lib.ts";

const HELP = `npm run setup [-- --yes]

Sets up the credential expiry monitor in a Cloudflare account and deploys it. Sign in first with npx cf auth login.
Run it again any time: it reuses what it finds and only creates what's missing.

  --yes   Take every answer from deployment.json without asking (a re-run, or CI with CLOUDFLARE_API_TOKEN). A scanning
          token setup can't create is read from an environment variable named like its secret (SCAN_TOKEN_PROD).`;

/** The scanning token's read permissions (RUNBOOK 4.1). Zone ones apply to every zone in the account. */
const ACCOUNT_PERMISSIONS = [
  "Account API Tokens Read",
  "Access: Service Tokens Read",
  "Account Settings Read",
  "Account: SSL and Certificates Read",
  "Access: Mutual TLS Certificates Read",
  "Zero Trust Read",
];
const ZONE_PERMISSIONS = ["Zone Read", "SSL and Certificates Read"];

/**
 * Permission group IDs are the same in every account. Used when the sign-in may create tokens but not list permission
 * groups (a cf OAuth sign-in); Cloudflare rejects the request if one is wrong.
 */
const PERMISSION_IDS: Readonly<Record<string, string>> = {
  "Account API Tokens Read": "eb56a6953c034b9d97dd838155666f06",
  "Access: Service Tokens Read": "91f7ce32fa614d73b7e1fc8f0e78582b",
  "Account Settings Read": "c1fde68c7bcc44588cbb6ddbc16d6480",
  "Account: SSL and Certificates Read": "a7a233f9604845c787d4c8c39ac09c21",
  "Access: Mutual TLS Certificates Read": "4f3196a5c95747b6ad82e34e1d0a694f",
  "Zero Trust Read": "3f376c8e6f764a938b848bd01c8995c4",
  "Zone Read": "c8fed203ed3043cba015a93ad1616f1f",
  "SSL and Certificates Read": "7b7216b327b04b8fbc8f524e1f9b7531",
};

interface Account {
  id: string;
  name: string;
}
interface Zone {
  id: string;
  name: string;
}
interface AccessApp {
  id: string;
  aud: string;
  name?: string;
  policies: { id: string | undefined; name: string | undefined }[];
}

/** The Allow policy's name, so a re-run recognizes the policy an earlier run created. */
const policyName = (hostname: string) => `Credential expiry monitor users (${hostname})`;

/** Uploaded for a skipped token: it fails the token check, so the source shows as failing with the fix. */
const UNSET_TOKEN = "not-set";

const COMMENT = "This deployment's settings (decision 62). npm run setup writes this file and cloudflare.config.ts reads it. No secrets: tokens and keys are Worker secrets.";

/** Writes deployment.json, keeping the previous version as deployment.json.bak when it changes. */
function saveDeployment(deployment: Deployment): void {
  parseDeployment(deployment);
  const next = `${JSON.stringify({ $comment: COMMENT, ...deployment }, null, 2)}\n`;
  const current = existsSync(DEPLOYMENT_FILE) ? readFileSync(DEPLOYMENT_FILE, "utf8") : null;
  if (current === next) return;
  if (current !== null) writeFileSync(`${DEPLOYMENT_FILE}.bak`, current);
  writeFileSync(DEPLOYMENT_FILE, next);
}
interface Database {
  uuid: string;
  name: string;
}
interface PermissionGroup {
  id: string;
  name: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const strs = (value: unknown) => (Array.isArray(value) ? value.map(str).filter((v): v is string => v !== undefined) : []);
const sub = (value: unknown) => (isRecord(value) ? value : {});

// Parsers for cf output: only the fields setup uses, and only entries that have them.
const toAccount = (r: Record<string, unknown>): Account[] => {
  const id = str(r["id"]);
  const name = str(r["name"]);
  return id && name ? [{ id, name }] : [];
};
const toZone: (r: Record<string, unknown>) => Zone[] = toAccount;
const toGroup: (r: Record<string, unknown>) => PermissionGroup[] = toAccount;
const toDatabase = (r: Record<string, unknown>): Database[] => {
  const uuid = str(r["uuid"]);
  const name = str(r["name"]);
  return uuid && name ? [{ uuid, name }] : [];
};
const toAccessApp = (r: Record<string, unknown>): AccessApp[] => {
  const id = str(r["id"]);
  const aud = str(r["aud"]);
  if (!id || !aud) return [];
  const name = str(r["name"]);
  const policies = (Array.isArray(r["policies"]) ? r["policies"] : []).filter(isRecord).map((p) => ({ id: str(p["id"]), name: str(p["name"]) }));
  return [{ id, aud, ...(name ? { name } : {}), policies }];
};

const checkEmails = (value: string) => {
  const emails = list(value);
  const bad = emails.find((e) => !isEmail(e));
  return bad ? `${bad} isn't an email address.` : emails.length ? null : "Enter at least one email address.";
};

/** Every page of a cf list command that takes --page and --per-page. */
function pages(args: string[], o: CfOptions, perPage = 50): Record<string, unknown>[] {
  const all: Record<string, unknown>[] = [];
  for (let page = 1; page <= 40; page++) {
    const batch = cfList([...args, "--page", String(page), "--per-page", String(perPage)], o);
    all.push(...batch);
    if (batch.length < perPage) break;
  }
  return all;
}

/** A Worker secret name for an account: "NIST - Production" → SCAN_TOKEN_NIST_PRODUCTION. */
function secretName(label: string, taken: Set<string>): string {
  const slug = label.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "ACCOUNT";
  let name = `SCAN_TOKEN_${slug}`;
  for (let i = 2; taken.has(name); i++) name = `SCAN_TOKEN_${slug}_${i}`;
  taken.add(name);
  return name;
}

const sourceId = (label: string, taken: Set<string>) => {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "account";
  let id = slug;
  for (let i = 2; taken.has(id) || id.startsWith("usr"); i++) id = `${slug}-${i}`;
  taken.add(id);
  return id;
};

/** Checks a pasted token with Cloudflare: an account token, or a user token that can read the account. */
async function tokenWorks(token: string, accountId: string, region: Region): Promise<boolean | null> {
  if (region === "fedramp-high") return null;
  for (const path of [`/accounts/${accountId}/tokens/verify`, "/user/tokens/verify"]) {
    try {
      const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      const body: unknown = await r.json().catch(() => null);
      if (r.ok && isRecord(body) && isRecord(body["result"]) && body["result"]["status"] === "active") return true;
    } catch {
      return null;
    }
  }
  return false;
}

/** Creates a read-only account API token for a source, or null when the signed-in user can't. */
function createScanToken(source: DeploymentSource, hostname: string, region: Region): { id: string; value: string } | null {
  const accountId = source.accountId ?? "";
  const o: CfOptions = { accountId, region };
  try {
    let groups: PermissionGroup[] = [];
    try {
      groups = cfList(["accounts", "tokens", "permission-groups", "list"], o).flatMap(toGroup);
    } catch {
      // Not allowed for every sign-in; the known IDs below are used instead.
    }
    const ids = (names: string[]) =>
      names.map((name) => {
        const id = groups.find((g) => g.name === name)?.id ?? PERMISSION_IDS[name];
        if (!id) throw new Error(`the permission "${name}" isn't available in this account`);
        return { id };
      });
    const resource = `com.cloudflare.api.account.${accountId}`;
    const expires = new Date(Date.now() + 365 * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
    const body = {
      name: `Credential expiry monitor (${hostname}, read-only)`,
      expires_on: expires,
      policies: [
        { effect: "allow", resources: { [resource]: "*" }, permission_groups: ids(ACCOUNT_PERMISSIONS) },
        { effect: "allow", resources: { [resource]: { "com.cloudflare.api.account.zone.*": "*" } }, permission_groups: ids(ZONE_PERMISSIONS) },
      ],
    };
    const created = cfObject(["accounts", "tokens", "create", "--body", JSON.stringify(body)], o);
    const id = str(created["id"]);
    const value = str(created["value"]);
    if (!id || !value) throw new Error("Cloudflare didn't return the new token");
    return { id, value };
  } catch (error) {
    // Never echo cf's output here: a malformed answer could contain the token value.
    warn(`Couldn't create a scanning token for ${source.label ?? accountId}: ${error instanceof CfError && /didn't print JSON/.test(error.message) ? "unexpected answer from Cloudflare" : message(error)}`);
    return null;
  }
}

/**
 * Resolves with DNS queries rather than the operating system's resolver, which caches "no such host" from a lookup made
 * before the custom domain's record existed (up to the zone's negative TTL, often 30 minutes).
 */
const freshLookup: LookupFunction = (host, options, callback) => {
  resolve4(host).then(
    (addresses) => {
      const address = addresses[0];
      if (!address) return lookup(host, options, callback);
      return options.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4);
    },
    () => lookup(host, options, callback),
  );
};

/** One GET without following redirects: the status and Location header, or null when it can't connect. */
function probe(hostname: string): Promise<{ status: number; location: string } | null> {
  return new Promise((done) => {
    const req = httpsRequest({ host: hostname, path: "/", method: "GET", lookup: freshLookup, timeout: 10_000 }, (res) => {
      done({ status: res.statusCode ?? 0, location: String(res.headers.location ?? "") });
      res.destroy();
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(null));
    req.end();
  });
}

/** Waits for the dashboard to answer with a redirect to Access (the custom domain's certificate can take a minute). */
async function checkLive(hostname: string, teamDomain: string): Promise<"access" | "open" | "timeout"> {
  for (let i = 0; i < 30; i++) {
    const r = await probe(hostname);
    if (r && r.status >= 300 && r.status < 400 && r.location.includes(teamDomain)) return "access";
    if (r?.status === 200) return "open";
    await sleep(5_000);
  }
  return "timeout";
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return;
  }
  const yes = args.includes("--yes");
  const ask = await Prompter.create(yes);
  const existing = readDeploymentFile();

  console.log(bold("Credential expiry monitor setup"));
  info("This creates what's missing in your Cloudflare account and deploys the monitor. It's safe to run again.");

  // ------------------------------------------------------------ 1. account
  step("1. Account");
  const fedramp = await ask.confirm("Is the account in Cloudflare's FedRAMP High environment?", existing?.["complianceRegion"] === "fedramp-high");
  const region: Region = fedramp ? "fedramp-high" : "public";
  let accounts: Account[];
  try {
    accounts = cfList(["accounts", "list"], { region }).flatMap(toAccount);
  } catch (error) {
    throw new Error(`Couldn't list your Cloudflare accounts (${message(error)}). Sign in with npx cf auth login (or set CLOUDFLARE_API_TOKEN), then run npm run setup again.`);
  }
  const previousAccount = str(existing?.["accountId"]);
  const envAccount = str(process.env["CLOUDFLARE_ACCOUNT_ID"]);
  let accountId: string;
  if (accounts.length === 1 && accounts[0]) accountId = accounts[0].id;
  else if (accounts.length === 0) throw new Error("Your sign-in can't see any Cloudflare account.");
  else {
    // CLOUDFLARE_ACCOUNT_ID is only the default: a shell set up for another account mustn't pick it silently.
    const known = (id: string | undefined) => (id && accounts.some((a) => a.id === id) ? id : undefined);
    const fallback = known(previousAccount) ?? known(envAccount) ?? accounts[0]?.id ?? "";
    accountId = await ask.choose("Which account should the monitor run in?", accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.id})` })), fallback);
  }
  if (!isAccountId(accountId)) throw new Error(`${accountId} isn't a Cloudflare account ID.`);
  const accountName = accounts.find((a) => a.id === accountId)?.name ?? accountId;
  ok(`${accountName} (${accountId})`);
  const o: CfOptions = { accountId, region };

  // A deployment.json for this account gives the defaults; one for another account is kept as a backup.
  const same = previousAccount === accountId;
  const base: Record<string, unknown> = same && existing ? existing : {};
  if (existing && !same) warn(`deployment.json is set up for another account (${previousAccount ?? "unknown"}). Starting over; it will be saved as deployment.json.bak.`);
  // Checked before anything is created, so a bad name in deployment.json stops setup at once.
  const workerName = str(base["workerName"]) ?? DEFAULT_WORKER_NAME;
  const databaseName = str(sub(base["database"])["name"]) ?? DEFAULT_DATABASE_NAME;
  if (!isWorkerName(workerName)) throw new Error(`workerName in deployment.json isn't a valid Worker name: use lowercase letters, digits, - and _ (up to 63).`);
  if (!isDatabaseName(databaseName)) throw new Error(`database.name in deployment.json isn't a valid D1 name: use letters, digits, - and _ (up to 64).`);

  // ------------------------------------------------------------ 2. dashboard
  step("2. Dashboard");
  const zones = pages(["zones", "list", "--account-id", accountId], o).flatMap(toZone);
  const zoneFor = (host: string) =>
    zones.filter((z) => host === z.name || host.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0];
  const previousHost = str(base["hostname"]);
  const hostname = (
    await ask.ask("Dashboard hostname, on a zone in this account (for example notifier.example.gov)", previousHost, (value) => {
      const host = value.toLowerCase();
      if (!isHostname(host)) return "Enter a hostname like notifier.example.gov, without https://.";
      if (!zoneFor(host)) {
        const some = zones.slice(0, 6).map((z) => z.name).join(", ");
        return zones.length ? `No zone in this account matches ${host}. Use a hostname on ${some}${zones.length > 6 ? ", or another zone" : ""}.` : "This account has no zones. Add one first.";
      }
      return null;
    })
  ).toLowerCase();
  const zone = zoneFor(hostname);
  if (!zone) throw new Error(`No zone matches ${hostname}.`);
  if (hostname !== previousHost) {
    // The Worker's own record exists on a re-run; a new hostname must have none (Workers can't take over a record).
    const records = cfList(["dns", "records", "list", "--zone", zone.id, "--name", hostname], o);
    if (records.length) {
      throw new Error(`${hostname} already has a DNS record (${records.map((r) => str(r["type"]) ?? "?").join(", ")}). Delete it in DNS > Records, or choose another hostname, then run npm run setup again.`);
    }
  }
  ok(`https://${hostname} (zone ${zone.name}), Worker ${workerName}`);

  // ------------------------------------------------------------ 3. people
  step("3. People");
  const previousAccess = sub(base["access"]);
  const admins = list(
    await ask.ask("Admin emails, comma-separated (admins change settings; everyone else who signs in can view)", strs(base["admins"]).join(", ") || undefined, checkEmails),
  );
  const apps = cfList(["zero-trust", "access", "applications", "list", "--domain", hostname, "--exact"], o).flatMap(toAccessApp);
  const app = apps[0];
  let allow: string[] = [];
  if (app) {
    ok(`Access application "${app.name ?? app.id}" already protects ${hostname}; its policies stay as they are.`);
  } else {
    const previousAllow = strs(previousAccess["allow"]).filter((a) => !admins.includes(a));
    const answer = await ask.ask("Who else can sign in? Emails or @domains, comma-separated, or - for nobody else", previousAllow.join(", ") || "-", (value) => {
      if (value.trim() === "-") return null;
      const bad = list(value).find((a) => !(a.startsWith("@") ? isHostname(a.slice(1)) : isEmail(a)));
      return bad ? `${bad} isn't an email address or @domain.` : null;
    });
    allow = answer.trim() === "-" ? [] : list(answer);
  }
  const alertRecipient = (await ask.ask("Where should alert emails go first? (more can be added on Notifications)", str(base["alertRecipient"]) ?? admins[0], (v) => (isEmail(v) ? null : "Enter an email address."))).toLowerCase();

  // ------------------------------------------------------------ 4. email
  step("4. Email");
  const previousEmail = sub(base["email"]);
  const provider = await ask.choose(
    "How should alert emails be sent?",
    [
      { value: "microsoft365", label: "From a Microsoft 365 mailbox (set up on the Notifications page after the deploy)" },
      { value: "cloudflare", label: "Cloudflare Email Service (its sending domain must already be onboarded)" },
    ],
    previousEmail["provider"] === "cloudflare" ? "cloudflare" : "microsoft365",
  );
  let email: EmailSettings;
  if (provider === "cloudflare") {
    const from = (await ask.ask("Send alerts from", str(previousEmail["from"]), (v) => (isEmail(v) ? null : "Enter an email address."))).toLowerCase();
    const allowed = list(
      await ask.ask("Addresses alerts may go to (Email Service only delivers to this list)", strs(previousEmail["allowedRecipients"]).join(", ") || alertRecipient, checkEmails),
    );
    email = { provider: "cloudflare", from, fromName: str(previousEmail["fromName"]) ?? "Credential expiry monitor", allowedRecipients: [...new Set([alertRecipient, ...allowed])] };
  } else {
    email = { provider: "microsoft365" };
  }

  // ------------------------------------------------------------ 5. accounts to scan
  step("5. Accounts to scan");
  const previousSources = (Array.isArray(base["sources"]) ? base["sources"] : []).filter(isRecord);
  const previousAccountSources = previousSources.filter((s) => s["kind"] !== "user");
  const scanIds = list(
    await ask.ask(
      "Account IDs to scan, comma-separated (each gets its own read-only token)",
      previousAccountSources.map((s) => str(s["accountId"])).filter(Boolean).join(", ") || accountId,
      (value) => {
        const bad = list(value).find((id) => !isAccountId(id));
        return bad ? `${bad} isn't a 32-character account ID.` : list(value).length ? null : "Enter at least one account ID.";
      },
    ),
  );
  const takenIds = new Set(previousSources.map((s) => str(s["id"])).filter((v): v is string => v !== undefined));
  const takenSecrets = new Set(previousSources.map((s) => str(s["secret"])).filter((v): v is string => v !== undefined));
  const sources: DeploymentSource[] = scanIds.map((id) => {
    const kept = previousAccountSources.find((s) => s["accountId"] === id);
    const label = str(kept?.["label"]) ?? accounts.find((a) => a.id === id)?.name;
    const keptId = str(kept?.["id"]);
    const keptSecret = str(kept?.["secret"]);
    const keptToken = str(kept?.["tokenId"]);
    return {
      id: keptId ?? sourceId(label ?? `account-${id.slice(0, 8)}`, takenIds),
      kind: "account",
      ...(label ? { label } : {}),
      accountId: id,
      secret: keptSecret ?? secretName(label ?? id.slice(0, 8), takenSecrets),
      ...(keptToken ? { tokenId: keptToken } : {}),
    };
  });
  // User sources from an earlier deployment.json stay as they are; new ones are added on the Sources page instead.
  for (const s of previousSources.filter((s) => s["kind"] === "user")) {
    const id = str(s["id"]);
    const secret = str(s["secret"]);
    if (id && secret) sources.push({ id, kind: "user", secret, ...(str(s["label"]) ? { label: str(s["label"]) ?? "" } : {}) });
  }
  for (const s of sources.filter((x) => x.kind === "account")) ok(`${s.label ?? s.accountId} → Worker secret ${s.secret}`);

  // ------------------------------------------------------------ plan
  step("Ready");
  info(`Account        ${accountName}${region === "fedramp-high" ? " (FedRAMP High)" : ""}`);
  info(`Dashboard      https://${hostname}`);
  info(`Admins         ${admins.join(", ")}`);
  info(`Sign-in        ${app ? "the existing Access application's policies" : [...admins, ...allow].join(", ")}`);
  info(`Alert email    ${alertRecipient}, sent ${email.provider === "cloudflare" ? `by Email Service from ${email.from}` : "from Microsoft 365 (set up after the deploy)"}`);
  info(`Scans          ${sources.filter((s) => s.kind === "account").map((s) => s.label ?? s.accountId).join(", ")}`);
  if (!(await ask.confirm("Set this up and deploy?", true))) {
    info("Nothing was changed.");
    return;
  }

  // ------------------------------------------------------------ 6. Access
  step("6. Cloudflare Access");
  let teamDomain: string | undefined;
  try {
    teamDomain = str(cfObject(["zero-trust", "organization", "get"], o)["auth_domain"]);
  } catch {
    teamDomain = undefined;
  }
  if (!teamDomain) {
    throw new Error("This account has no Zero Trust organization yet. Open Zero Trust in the Cloudflare dashboard once, choose a team name and a plan (Free works), then run npm run setup again.");
  }
  let access: Deployment["access"];
  if (app) {
    // Only an application and policy an earlier run created (recorded, or recognized by the policy's name) are
    // recorded, so teardown never deletes an application someone set up by hand.
    const recorded = str(previousAccess["appId"]) === app.id;
    const policyId = (recorded ? str(previousAccess["policyId"]) : undefined) ?? app.policies.find((p) => p.name === policyName(hostname))?.id;
    const ours = recorded || policyId !== undefined;
    access = { teamDomain, aud: app.aud, ...(ours ? { appId: app.id } : {}), ...(ours && policyId ? { policyId } : {}) };
    ok(`Using "${app.name ?? app.id}"${ours ? "" : ". npm run teardown leaves it in place"}.`);
  } else {
    const include = [...admins, ...allow].map((a) => (a.startsWith("@") ? { email_domain: { domain: a.slice(1) } } : { email: { email: a } }));
    const policy = cfObject(["zero-trust", "access", "policies", "create", "--body", JSON.stringify({ name: policyName(hostname), decision: "allow", include })], o);
    const policyId = str(policy["id"]);
    if (!policyId) throw new Error("Cloudflare didn't return the new Access policy's ID.");
    let created: Record<string, unknown>;
    try {
      created = cfObject(["zero-trust", "access", "applications", "create", "--body", JSON.stringify({
        name: "Credential expiry monitor",
        type: "self_hosted",
        domain: hostname,
        destinations: [{ type: "public", uri: hostname }],
        session_duration: "24h",
        app_launcher_visible: true,
        policies: [{ id: policyId, precedence: 1 }],
      })], o);
    } catch (error) {
      cfJson(["zero-trust", "access", "policies", "delete", policyId, "--force"], o);
      throw error;
    }
    const appId = str(created["id"]);
    const aud = str(created["aud"]);
    if (!appId || !aud) throw new Error("Cloudflare didn't return the new Access application's ID and audience tag.");
    access = { teamDomain, aud, appId, policyId, ...(allow.length ? { allow } : {}) };
    ok(`Created the Access application for ${hostname}, allowing ${[...admins, ...allow].join(", ")}.`);
  }

  // ------------------------------------------------------------ 7. database
  step("7. Database");
  let database = pages(["d1", "list"], o, 100).flatMap(toDatabase).find((x) => x.name === databaseName);
  if (database) ok(`Using D1 ${databaseName} (${database.uuid}).`);
  else {
    const created = cfObject(["d1", "create", "--name", databaseName], o);
    const uuid = str(created["uuid"]);
    if (!uuid) throw new Error("Cloudflare didn't return the new database's ID.");
    database = { uuid, name: databaseName };
    ok(`Created D1 ${databaseName} (${uuid}).`);
  }

  // Recorded now, so a run that stops later can be resumed (or torn down) with what it created.
  const deployment: Deployment = {
    accountId,
    complianceRegion: region,
    workerName,
    hostname,
    database: { name: database.name, id: database.uuid },
    access,
    admins,
    alertRecipient,
    email,
    sources,
  };
  saveDeployment(deployment);
  ok("Saved deployment.json.");

  // ------------------------------------------------------------ 8. secrets
  step("8. Secrets");
  let present: Set<string>;
  try {
    present = new Set(cfList(["workers", "secrets", "list", "--worker", workerName], o).flatMap((s) => str(s["name"]) ?? []));
  } catch (error) {
    // A first deploy: the Worker doesn't exist yet.
    if (!/not found|10007|does not exist|could not find|404/i.test(message(error))) throw error;
    present = new Set();
  }
  const secrets: Record<string, string> = {};
  const skipped: DeploymentSource[] = [];
  if (present.has("CHANNEL_SECRET_KEY")) ok("CHANNEL_SECRET_KEY is already set. It's kept, so stored secrets stay readable.");
  else {
    secrets["CHANNEL_SECRET_KEY"] = randomBytes(32).toString("base64");
    ok("Generated CHANNEL_SECRET_KEY (32 random bytes).");
  }
  for (const source of sources) {
    const label = source.label ?? source.accountId ?? source.id;
    if (present.has(source.secret)) {
      ok(`${source.secret} (${label}) is already set.`);
      continue;
    }
    if (source.kind === "user") {
      throw new Error(`${source.secret} (a user token in deployment.json) isn't set on the Worker. Set it with npx wrangler secret put ${source.secret} --name ${workerName}, or remove that source from deployment.json and add the token on the Sources page instead.`);
    }
    // A token this setup created earlier whose value never reached the Worker can't be recovered; replace it.
    if (source.tokenId) {
      try {
        cfJson(["accounts", "tokens", "delete", source.tokenId, "--force"], { accountId: source.accountId ?? accountId, region });
      } catch {
        // Already gone.
      }
      delete source.tokenId;
    }
    saveDeployment(deployment);
    const token = createScanToken(source, hostname, region);
    if (token) {
      secrets[source.secret] = token.value;
      source.tokenId = token.id;
      // The token's ID is recorded at once, so teardown can delete it even if the deploy fails.
      saveDeployment(deployment);
      ok(`Created a read-only scanning token for ${label} (expires in 1 year; the monitor reminds you before then).`);
      continue;
    }
    // A token in an environment variable named like the secret (SCAN_TOKEN_PROD=… npm run setup -- --yes) is used as is.
    const fromEnv = str(process.env[source.secret]);
    if (fromEnv) {
      secrets[source.secret] = fromEnv;
      ok(`Using ${source.secret} from the environment for ${label}.`);
      continue;
    }
    if (yes) throw new Error(`No token for ${label}. Set ${source.secret} in the environment to its value, or run npm run setup without --yes.`);
    info("Creating tokens needs a CLOUDFLARE_API_TOKEN with Account API Tokens Write; a cf sign-in can't. Create one by hand in");
    info(`${label}: Manage Account > Account API Tokens > Create Token > Custom token, with an expiry date (1 year) and these`);
    info(`read permissions: ${ACCOUNT_PERMISSIONS.join(", ")}, and for all zones: ${ZONE_PERMISSIONS.join(", ")}.`);
    info("Press Enter without a token to skip it for now.");
    for (let attempt = 1; ; attempt++) {
      const value = await ask.secret(`Paste the token for ${label}`);
      if (!value) {
        // cf deploy needs a value for every secret. This one fails the token check, so Sources says what to do.
        secrets[source.secret] = UNSET_TOKEN;
        skipped.push(source);
        warn(`Skipped. ${label} shows as failing on Sources until its token is set.`);
        break;
      }
      const works = await tokenWorks(value, source.accountId ?? accountId, region);
      if (works !== false) {
        secrets[source.secret] = value;
        ok(works ? "The token works." : "Couldn't check the token from here; Sources will show if it's wrong.");
        break;
      }
      warn("Cloudflare didn't accept that token. Copy the whole value again, or press Enter to skip it.");
      if (attempt >= 3) throw new Error(`No working token for ${label}.`);
    }
  }

  // ------------------------------------------------------------ 9. deploy
  step("9. Deploy");
  saveDeployment(deployment);

  if (!cfRun(["d1", "migrations", "apply", database.uuid, "--dir", join(ROOT, "migrations")], { ...o, inProject: true }, yes ? "ignore" : "inherit")) {
    throw new Error("The database migrations didn't apply. Fix the error above, then run npm run setup again.");
  }
  ok("Database tables are up to date.");

  const deployArgs = ["deploy"];
  if (Object.keys(secrets).length) {
    // JSON, so values aren't expanded like dotenv. In a private temporary directory that's removed afterwards.
    const file = join(privateDir(), "secrets.json");
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
    chmodSync(file, 0o600);
    deployArgs.push("--secrets-file", file);
  }
  if (!cfRun(deployArgs, { ...o, inProject: true })) {
    throw new Error("The deploy failed. Fix the error above, then run npm run setup again; it picks up where it stopped.");
  }

  // ------------------------------------------------------------ 10. check
  step("10. Check");
  info(`Waiting for https://${hostname} to answer (a new certificate can take a minute)…`);
  const live = await checkLive(hostname, teamDomain);
  if (live === "access") ok(`https://${hostname} sends visitors to Cloudflare Access to sign in.`);
  else if (live === "open") warn(`https://${hostname} answered without asking anyone to sign in. Check that the Access application covers ${hostname}.`);
  else warn(`https://${hostname} didn't answer yet. Try it in a few minutes; a computer that looked the name up too early may need up to 30 minutes.`);

  console.log(`\n${bold("Done.")} Open https://${hostname} and sign in as an admin.`);
  for (const s of skipped) {
    info(`- Set the scanning token for ${s.label ?? s.accountId}: npx wrangler secret put ${s.secret} --name ${workerName} (RUNBOOK 4.3).`);
  }
  info("- On Sources, select Scan now to run the first scan.");
  if (email.provider === "microsoft365") info("- On Notifications, set up Email delivery for Microsoft 365 (RUNBOOK 3.11), then send a test.");
  else info(`- Check that ${email.from.split("@")[1] ?? "the sender's domain"} is onboarded in Email Service, then send a test on Notifications.`);
  info(`- Keep deployment.json with the code. To change a setting later, edit it or run npm run setup again, then npm run deploy.`);
  info(dim("- To remove everything this created: npm run teardown."));
}

main()
  .catch((error: unknown) => {
    fail(message(error));
    process.exitCode = 1;
  })
  .finally(cleanup);
