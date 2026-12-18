import { NEEDS_ACTION } from "../../../shared/credentials.ts";
import { ApiError, SessionExpiredError, type RequestOptions } from "../client";
import { getOverride, type FixtureName } from "../../lib/overrides";
import { overviewFixture } from "./overview";
import { TYPE_PAGES } from "../../../shared/labels.ts";
import { FIXTURE_NOW } from "../../lib/clock";
import type {
  AddUserTokenResponse,
  AdminsResponse,
  AlertsResponse,
  Channel,
  ChannelInput,
  CredentialDetail,
  CredentialsResponse,
  EmailDelivery,
  EmailDeliveryInput,
  Me,
  Mute,
  Settings,
  TestResult,
} from "../types";
import { buildWorld, toRow, type World } from "./world";
import { USAGE_WINDOW } from "./usage";

export { activeFixtureName as activeFixture } from "../../lib/overrides";

const worlds = new Map<FixtureName, World>();
function world(name: FixtureName): World {
  let w = worlds.get(name);
  if (!w) {
    w = buildWorld(name);
    worlds.set(name, w);
  }
  return w;
}

const adminWorlds = new Map<FixtureName, AdminsResponse>();

function adminsFixture(name: FixtureName, w: World, method: string, pathname: string, body: Record<string, unknown> | undefined): AdminsResponse {
  let data = adminWorlds.get(name);
  if (!data) {
    const at = (hours: number) => new Date(FIXTURE_NOW - hours * 3_600_000).toISOString();
    data = {
      admins: [
        { email: w.me.email, source: "config", addedBy: null, addedAt: null, lastSeenAt: at(0) },
        { email: "sam.lee@example.com", source: "dashboard", addedBy: w.me.email, addedAt: at(24 * 12), lastSeenAt: at(5) },
      ],
      people: [
        { email: w.me.email, role: "admin", lastSeenAt: at(0) },
        { email: "sam.lee@example.com", role: "admin", lastSeenAt: at(5) },
        { email: "jordan.kim@example.com", role: "viewer", lastSeenAt: at(30) },
        { email: "riley.chen@example.com", role: "viewer", lastSeenAt: at(24 * 6) },
      ],
    };
    adminWorlds.set(name, data);
  }
  if (method === "POST") {
    const email = String(body?.["email"] ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(422, "validation", "Enter a valid email address.", { email: "Enter a valid email address." });
    if (!data.admins.some((a) => a.email === email)) data.admins.push({ email, source: "dashboard", addedBy: w.me.email, addedAt: nowIso(), lastSeenAt: null });
    data.people = data.people.map((p) => (p.email === email ? { ...p, role: "admin" } : p));
  }
  if (method === "DELETE") {
    const email = decodeURIComponent(pathname.split("/").pop() ?? "");
    const entry = data.admins.find((a) => a.email === email);
    if (entry?.source === "config") throw new ApiError(409, "config_admin", `${email} is listed as an admin in deployment.json, so it can only be removed there.`);
    if (email === w.me.email) throw new ApiError(409, "self", "You can't remove your own admin access. Ask another admin.");
    data.admins = data.admins.filter((a) => a.email !== email);
    data.people = data.people.map((p) => (p.email === email ? { ...p, role: "viewer" } : p));
  }
  return data;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = () => new Date(FIXTURE_NOW).toISOString();

function withRoleOverride(me: Me): Me {
  const role = getOverride("role");
  return role === "admin" || role === "viewer" ? { ...me, role } : me;
}

function recount(w: World): void {
  const listed = w.credentials.filter((c) => !c.removedAt);
  w.status.counts = {
    ...w.status.counts,
    needsAction: listed.filter((c) => !c.muted && NEEDS_ACTION.has(c.status)).length,
    noExpiry: listed.filter((c) => !c.muted && c.status === "no_expiry").length,
    muted: listed.filter((c) => c.muted).length,
  };
}

function findCredential(w: World, id: string): CredentialDetail {
  if (w.detailOverride === "not_found") throw new ApiError(404, "not_found", "Credential not found");
  if (w.detailOverride) return w.detailOverride;
  const found = w.credentials.find((c) => c.id === id);
  if (!found) throw new ApiError(404, "not_found", "Credential not found");
  return found;
}

function updateCredential(w: World, id: string, update: (c: CredentialDetail) => CredentialDetail): CredentialDetail {
  const current = findCredential(w, id);
  const next = update(current);
  if (w.detailOverride && w.detailOverride !== "not_found") w.detailOverride = next;
  w.credentials = w.credentials.map((c) => (c.id === current.id ? next : c));
  recount(w);
  return next;
}

function alertsResponse(w: World, params: URLSearchParams): AlertsResponse {
  const status = params.get("status") ?? "all";
  const channel = params.get("channel");
  const credential = params.get("credential");
  const q = (params.get("q") ?? "").trim().toLowerCase();
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);
  const items = w.alerts.filter((a) => {
    if (status === "all" ? a.status === "skipped" : a.status !== status) return false;
    if (channel && !a.deliveries.some((d) => d.channelId === channel)) return false;
    if (credential && !(a.subject.kind === "credential" && a.subject.id === credential)) return false;
    if (q) {
      const text = a.subject.kind === "credential" ? `${a.subject.name} ${a.subject.scopeLabel ?? ""}` : a.subject.label;
      if (!text.toLowerCase().includes(q)) return false;
    }
    return true;
  });
  const subject = credential ? w.alerts.find((a) => a.subject.kind === "credential" && a.subject.id === credential)?.subject : undefined;
  const credentialName =
    subject?.kind === "credential" ? subject.name : credential ? (w.credentials.find((c) => c.id === credential)?.name ?? credential) : null;
  return {
    items: items.slice((page - 1) * 50, page * 50),
    total: items.length,
    page,
    perPage: 50,
    failedCount: w.status.failedAlerts,
    channels: [
      ...w.channels.map((c) => ({ id: c.id, name: c.name, deleted: false })),
      ...w.deletedChannels.map((c) => ({ ...c, deleted: true })),
    ],
    credential: credential ? { id: credential, name: credentialName ?? credential } : null,
  };
}

function channelFromInput(input: ChannelInput, existing?: Channel): Channel {
  const urlDisplay = input.webhook?.url ? `${new URL(input.webhook.url).origin}/…` : existing?.webhook?.urlDisplay ?? "";
  return {
    id: existing?.id ?? `chn_${Math.random().toString(36).slice(2, 8)}`,
    name: input.name,
    type: input.type,
    enabled: input.enabled,
    recipients: input.type === "email" ? (input.recipients ?? []) : undefined,
    webhook:
      input.type === "webhook"
        ? {
            urlDisplay,
            authHeaderName: input.webhook?.authHeaderName ?? existing?.webhook?.authHeaderName ?? null,
            hasAuthHeader:
              input.webhook?.authHeaderValue === null ? false : Boolean(input.webhook?.authHeaderValue) || Boolean(existing?.webhook?.hasAuthHeader),
            hasSigningSecret:
              input.webhook?.signingSecret === null ? false : Boolean(input.webhook?.signingSecret) || Boolean(existing?.webhook?.hasSigningSecret),
          }
        : undefined,
    lastDelivery: existing?.lastDelivery ?? null,
    updatedBy: "alex.morgan@example.com",
    updatedAt: nowIso(),
  };
}

function testResult(channel: Pick<Channel, "type" | "recipients">): TestResult {
  if (getOverride("fail") === "mutations") {
    return { ok: false, message: "HTTP 401 Unauthorized", httpStatus: 401, at: nowIso() };
  }
  return channel.type === "email"
    ? { ok: true, message: `Sent to ${channel.recipients?.length ?? 0} recipients`, httpStatus: null, at: nowIso() }
    : { ok: true, message: "HTTP 200 OK", httpStatus: 200, at: nowIso() };
}

const tokenError = (message: string, status = 422) => new ApiError(status, status === 409 ? "already_covered" : "validation", message, { token: message });
const FIX_STEPS = "open My Profile > API Tokens in the Cloudflare dashboard, select Edit on the token";
const SAVE_STEPS = "then select Continue to summary and Update token. The token value doesn't change, so paste the same token here again.";

/**
 * Decision 56 in fixtures. The token's text picks the outcome, so every error can be shown:
 * "cfat_…" account token, "noread" missing API Tokens Read, "nouser" missing User Details Read, "noexpiry" no end date
 * (decision 59), "write" not read-only,
 * "bad" rejected by Cloudflare. Anything else of 20+ characters is a valid token owned by the signed-in user.
 */
function addUserToken(w: World, body: Record<string, unknown> | undefined): AddUserTokenResponse {
  const token = String(body?.["token"] ?? "").trim();
  const replaceId = typeof body?.["replaceId"] === "string" ? body["replaceId"] : null;
  if (!token) throw tokenError("Paste the token.");
  if (/\s/.test(token) || token.length < 20) throw tokenError("That doesn't look like an API token. Copy the whole value again, with no spaces.");
  if (token.startsWith("cfat_")) {
    throw tokenError("This is an account API token (it starts with cfat_). Create a user API token in My Profile > API Tokens instead; user tokens start with cfut_.");
  }
  if (token.includes("bad")) {
    throw tokenError("Cloudflare didn't accept this token. Copy the whole value again. If it's an account API token, create a user API token in My Profile > API Tokens instead.");
  }
  if (token.includes("nouser")) {
    throw tokenError(`This token can't read your user details, so the monitor can't tell whose tokens these are. To fix it, ${FIX_STEPS}, and in its User policy set User Details to Read, ${SAVE_STEPS}`);
  }
  if (token.includes("noread")) throw tokenError(`This token can't read your API tokens. To fix it, ${FIX_STEPS}, and in its User policy set API Tokens to Read, ${SAVE_STEPS}`);
  if (token.includes("noexpiry")) {
    throw tokenError("This token never expires. The monitor only takes tokens with an end date, so it can remind you to replace them. Edit the token in My Profile > API Tokens and give it an end date, or create a new one with 1 year under Token expiration, then paste it here.");
  }
  if (token.includes("write")) {
    throw tokenError("This token can do more than the monitor needs (API Tokens Write, DNS Write, access to accounts or zones). Create a user API token with only API Tokens Read and User Details Read in a User policy.");
  }
  const replacing = replaceId ? w.sources.sources.find((s) => s.id === replaceId) : undefined;
  const email = (replacing?.userEmail ?? w.me.email).toLowerCase();
  const existing = w.sources.sources.find((s) => s.kind === "user" && s.userEmail?.toLowerCase() === email);
  if (existing?.origin === "config") throw tokenError(`${email}'s tokens are already monitored by the ${existing.secretName} Worker secret.`, 409);
  const at = nowIso();
  if (existing) {
    existing.status = "never_scanned";
    existing.lastError = null;
  } else {
    w.sources.sources.push({
      id: `usr_${email.replace(/[^a-z0-9]/g, "").slice(0, 16).toUpperCase()}`,
      label: email,
      kind: "user",
      origin: "dashboard",
      secretName: null,
      added: { by: w.me.email, at },
      status: "never_scanned",
      consecutiveFailures: 0,
      lastScannedAt: null,
      lastError: null,
      token: null,
      coverage: [],
      userEmail: email,
      usage: null,
    });
    w.status.sourcesConfigured = w.sources.sources.length;
    const coverage = w.sources.userCoverage;
    if (coverage.uncovered.includes(email)) {
      coverage.uncovered = coverage.uncovered.filter((e) => e !== email);
      coverage.covered = [...coverage.covered, email].sort();
    }
    w.sources.unknownTokens.items = w.sources.unknownTokens.items.map((t) => (t.ownerEmail === email ? { ...t, ownerCovered: true } : t));
  }
  return { sourceId: existing?.id ?? w.sources.sources[w.sources.sources.length - 1].id, email, replaced: Boolean(existing), expiresAt: "2027-12-10T19:00:00.000Z" };
}

function removeSource(w: World, id: string): void {
  const source = w.sources.sources.find((s) => s.id === id);
  if (!source) throw new ApiError(404, "not_found", "Source not found");
  if (source.origin === "config") {
    throw new ApiError(409, "config_source", "This source is set in deployment.json, so it can only be removed there.");
  }
  w.sources.sources = w.sources.sources.filter((s) => s.id !== id);
  w.status.sourcesConfigured = w.sources.sources.length;
  const email = source.userEmail?.toLowerCase();
  if (email) {
    w.credentials = w.credentials.map((c) => (c.type === "user_token" && c.scope.label === email ? { ...c, removedAt: nowIso(), removedReason: "source_removed" } : c));
    w.sources.userCoverage.covered = w.sources.userCoverage.covered.filter((e) => e !== email);
    w.sources.unknownTokens.items = w.sources.unknownTokens.items.map((t) => (t.ownerEmail === email ? { ...t, ownerCovered: false } : t));
    recount(w);
  }
}

/**
 * Decision 58 in fixtures, mirroring the Worker. The values pick the outcome. Tenant ID containing "bad" (tenant not
 * found), "wrongcloud" (AADSTS500011, under the cloud), "blocked" (Conditional Access, a banner), or "down" (Microsoft
 * unreachable: 502 on Save, a failed test result on Send test). Client secret containing "bad" (rejected). Sender
 * containing "noperm" (Send test without Mail.Send for that mailbox). Cloudflare without the binding or ALERT_FROM is
 * refused, as by the Worker.
 */
function emailDraftError(input: EmailDeliveryInput | undefined, w: World, forTest = false): ApiError | null {
  if (!input) return null;
  if (input.provider === "cloudflare" && !w.emailDelivery.cloudflareAvailable) {
    const message = "This Worker has no Email Service binding (EMAIL), so it can only send through Microsoft 365.";
    return new ApiError(422, "validation", message, { provider: message });
  }
  if (input.provider === "cloudflare" && !w.emailDelivery.cloudflareFrom) {
    const message = "ALERT_FROM isn't set, so Cloudflare Email Service has no sender. Set email.from in deployment.json and deploy, or keep Microsoft 365.";
    return new ApiError(422, "validation", message, { provider: message });
  }
  const m = input.microsoft365;
  if (input.provider !== "microsoft365" || !m) return null;
  // Decision 59: a new client secret comes with its expiry date.
  if (m.clientSecret && !m.secretExpiresAt) {
    const message = "Enter when this secret expires. Certificates & secrets in Entra shows it.";
    return new ApiError(422, "validation", "Check the highlighted fields.", { secretExpiresAt: message });
  }
  if (m.tenantId.includes("down") && !forTest) {
    return new ApiError(502, "microsoft_unavailable", "Couldn't reach Microsoft sign-in. Try again in a minute.");
  }
  if (m.tenantId.includes("blocked")) {
    return new ApiError(
      422,
      "microsoft_signin_failed",
      "A Conditional Access policy in your tenant blocked the app's sign-in (AADSTS53003). Ask your Entra admin to allow this app's workload identity to sign in from Cloudflare's network, or exclude it from the policy.",
    );
  }
  if (m.tenantId.includes("wrongcloud")) {
    const message = "Microsoft Graph for this cloud isn't available in the tenant. Check the Microsoft 365 cloud (GCC High or DoD).";
    return new ApiError(422, "validation", message, { cloud: message });
  }
  if (m.tenantId.includes("bad")) {
    const message = "Microsoft can't find this tenant. Check the Directory (tenant) ID and the cloud.";
    return new ApiError(422, "validation", message, { tenantId: message });
  }
  if (m.clientSecret?.includes("bad")) {
    const message = "Microsoft rejected the client secret. Paste the secret's Value, not its Secret ID.";
    return new ApiError(422, "validation", message, { clientSecret: message });
  }
  return null;
}

function saveEmailDelivery(w: World, body: Record<string, unknown> | undefined): EmailDelivery {
  const input = body as unknown as EmailDeliveryInput;
  const error = emailDraftError(input, w);
  if (error) throw error;
  const m = input.microsoft365;
  const previous = w.emailDelivery.microsoft365;
  w.emailDelivery = {
    ...w.emailDelivery,
    provider: input.provider,
    microsoft365:
      input.provider === "microsoft365" && m
        ? { cloud: m.cloud, tenantId: m.tenantId, clientId: m.clientId, sender: m.sender, hasClientSecret: Boolean(m.clientSecret) || Boolean(previous?.hasClientSecret), secretExpiresAt: m.secretExpiresAt ?? null }
        : previous,
    updatedBy: w.me.email,
    updatedAt: nowIso(),
  };
  w.emailDelivery.from = w.emailDelivery.provider === "microsoft365" ? (w.emailDelivery.microsoft365?.sender ?? null) : w.emailDelivery.cloudflareAvailable ? w.emailDelivery.cloudflareFrom : null;
  w.settings.alertFrom = w.emailDelivery.from;
  return w.emailDelivery;
}

/** Decision 59: deletes the Microsoft 365 settings; email moves to Cloudflare when it can send. */
function removeMicrosoft365(w: World): EmailDelivery {
  if (!w.emailDelivery.microsoft365) throw new ApiError(404, "not_found", "There are no Microsoft 365 settings to remove.");
  const cloudflareUsable = w.emailDelivery.cloudflareAvailable && Boolean(w.emailDelivery.cloudflareFrom);
  const provider = w.emailDelivery.provider === "cloudflare" || cloudflareUsable ? "cloudflare" : "microsoft365";
  w.emailDelivery = {
    ...w.emailDelivery,
    provider,
    microsoft365: null,
    from: provider === "cloudflare" && cloudflareUsable ? w.emailDelivery.cloudflareFrom : null,
    updatedBy: w.me.email,
    updatedAt: nowIso(),
  };
  w.settings.alertFrom = w.emailDelivery.from;
  return w.emailDelivery;
}

function testEmailDelivery(w: World, body: Record<string, unknown> | undefined): TestResult {
  const draft = body?.["draft"] as EmailDeliveryInput | undefined;
  const error = emailDraftError(draft, w, true);
  if (error) throw error;
  const sender = draft ? draft.microsoft365?.sender : w.emailDelivery.microsoft365?.sender;
  const provider = draft?.provider ?? w.emailDelivery.provider;
  if (getOverride("fail") === "mutations") {
    return provider === "microsoft365"
      ? { ok: false, message: "Microsoft sign-in failed: invalid_client", httpStatus: 401, at: nowIso() }
      : { ok: false, message: "HTTP 401 Unauthorized", httpStatus: 401, at: nowIso() };
  }
  if (provider === "microsoft365" && draft?.microsoft365?.tenantId.includes("down")) {
    return { ok: false, message: "Couldn't reach Microsoft sign-in", httpStatus: null, at: nowIso() };
  }
  if (provider === "microsoft365" && sender?.includes("noperm")) {
    return {
      ok: false,
      httpStatus: 403,
      at: nowIso(),
      message: `Microsoft 365 didn't let the app send as ${sender} (ErrorAccessDenied). Assign it Application Mail.Send for this mailbox in Exchange Online; a new assignment can take up to 2 hours.`,
    };
  }
  return { ok: true, message: "Sent to 1 recipient", httpStatus: null, at: nowIso() };
}

export async function handleFixtureRequest<T>(name: FixtureName, path: string, options: RequestOptions): Promise<T> {
  if (name === "loading") return new Promise<T>(() => {});
  const method = options.method ?? "GET";
  const url = new URL(path, window.location.origin);
  const { pathname } = url;
  const isTest = method === "POST" && /\/test$/.test(pathname);

  await delay(method === "GET" ? 300 : 500);

  if (name === "session-expired") throw new SessionExpiredError();
  if (name === "me-error") throw new ApiError(500, "internal", "Internal error");
  if (name === "error" && pathname !== "/api/me") throw new ApiError(500, "internal", "Internal error");
  if (name === "notifications-partial" && pathname === "/api/settings" && method === "GET") {
    throw new ApiError(500, "internal", "Internal error");
  }
  if (name === "notifications-email-error" && pathname === "/api/settings/email" && method === "GET") {
    throw new ApiError(500, "internal", "Internal error");
  }
  // Spec 12: 20 tests per admin per 10 minutes, channel and email delivery tests together.
  if (name === "notifications-tests-limited" && isTest) {
    throw new ApiError(429, "too_many_tests", "You've sent 20 tests in the last 10 minutes. Wait a few minutes, then try again.");
  }
  if (method !== "GET" && !isTest && getOverride("fail") === "mutations") {
    throw new ApiError(500, "internal", "Internal error");
  }

  const w = world(name);
  const body = options.body as Record<string, unknown> | undefined;
  const respond = (value: unknown) => structuredClone(value) as T;
  let m: RegExpExecArray | null;

  if (method === "GET" && pathname === "/api/me") return respond(withRoleOverride(w.me));
  if (method === "GET" && pathname === "/api/status") {
    // The latest scan that covered each type page: the last full scan, or a newer scan of that page.
    const pageRuns = Object.fromEntries(
      TYPE_PAGES.map((p) => {
        const own = w.scopedRuns[p.slug];
        const full = w.status.lastRun;
        return [p.slug, own && (!full || own.startedAt > full.startedAt) ? own : full];
      }),
    );
    return respond({ ...w.status, pageRuns });
  }

  if (method === "GET" && pathname === "/api/credentials") {
    const response: CredentialsResponse = {
      items: w.credentials.filter((c) => !c.removedAt).map(toRow),
      truncated: w.truncated,
      generatedAt: nowIso(),
      usageWindow: USAGE_WINDOW,
    };
    return respond(response);
  }
  if ((m = /^\/api\/credentials\/([^/]+)$/.exec(pathname)) && method === "GET") {
    return respond(findCredential(w, decodeURIComponent(m[1])));
  }
  if ((m = /^\/api\/credentials\/([^/]+)\/mute$/.exec(pathname))) {
    const id = decodeURIComponent(m[1]);
    if (method === "POST") {
      const mute: Mute = {
        by: w.me.email,
        at: nowIso(),
        reason: body?.["reason"] as Mute["reason"],
        note: (body?.["note"] as string | null) ?? null,
        until: (body?.["until"] as string | null) ?? null,
      };
      return respond(updateCredential(w, id, (c) => ({ ...c, muted: true, mute, nextAlert: null })));
    }
    if (method === "DELETE") return respond(updateCredential(w, id, (c) => ({ ...c, muted: false, mute: null })));
  }

  if (method === "POST" && pathname === "/api/scans") {
    if (w.status.running) {
      throw Object.assign(new ApiError(409, "scan_running", "A scan is already running."), { running: w.status.running });
    }
    const scope = typeof body?.["scope"] === "string" ? body["scope"] : null;
    const page = TYPE_PAGES.find((p) => p.slug === scope);
    const found = page ? w.credentials.filter((c) => !c.removedAt && page.types.includes(c.type)).length : w.credentials.filter((c) => !c.removedAt).length;
    const last = w.status.lastRun ?? w.sources.recentRuns[0];
    if (!last) throw new ApiError(500, "fixture", "This fixture has no scan runs to copy.");
    const run = { ...last, id: `run_manual_now_${scope ?? "all"}`, trigger: "manual" as const, triggeredBy: w.me.email, startedAt: nowIso(), finishedAt: null, status: "running" as const, scope, credentialsFound: null };
    w.status.running = run;
    await delay(2500);
    const finished = { ...run, finishedAt: nowIso(), credentialsFound: found, status: w.status.lastRun?.status === "running" ? "succeeded" as const : (w.status.lastRun?.status ?? "succeeded") };
    w.status.running = null;
    if (scope) {
      w.scopedRuns[scope] = finished;
    } else {
      w.status.lastRun = finished;
      if (finished.status === "succeeded" || finished.status === "partial") w.status.lastSuccessfulAt = finished.finishedAt;
    }
    w.sources.recentRuns = [finished, ...w.sources.recentRuns];
    return respond(finished);
  }
  if ((m = /^\/api\/scans\/([^/]+)$/.exec(pathname)) && method === "GET") {
    const run = w.runs[decodeURIComponent(m[1])];
    if (!run) throw new ApiError(404, "not_found", "Scan run not found");
    return respond(run);
  }

  if (method === "GET" && pathname === "/api/sources") return respond(w.sources);
  if (method === "GET" && pathname === "/api/oauth") return respond(w.oauth);
  if (method === "POST" && pathname === "/api/sources/user-tokens") return respond(addUserToken(w, body));
  if ((m = /^\/api\/sources\/([^/]+)$/.exec(pathname)) && method === "DELETE") {
    removeSource(w, decodeURIComponent(m[1]));
    return undefined as T;
  }
  if (method === "GET" && pathname === "/api/overview") return respond(overviewFixture(w, url.searchParams));

  if (method === "GET" && pathname === "/api/alerts") return respond(alertsResponse(w, url.searchParams));
  if (method === "POST" && pathname === "/api/alerts/retry") {
    let attempted = 0;
    for (const alert of w.alerts) {
      for (const delivery of alert.deliveries) {
        if (delivery.status === "failed") {
          attempted++;
          delivery.status = "sent";
          delivery.error = null;
          delivery.attempts++;
        }
      }
      if (alert.status === "failed" || alert.status === "partial") {
        alert.status = "sent";
        alert.nextRetryAt = null;
      }
    }
    w.status.failedAlerts = 0;
    return respond({ attempted, sent: attempted, failed: 0 });
  }

  if (method === "GET" && pathname === "/api/channels") return respond(w.channels);
  if (method === "POST" && pathname === "/api/channels") {
    if (w.channels.length >= 20) throw new ApiError(422, "validation", "You've reached the limit of 20 channels.");
    const channel = channelFromInput(body as unknown as ChannelInput);
    w.channels.push(channel);
    w.status.enabledChannels = w.channels.filter((c) => c.enabled).length;
    return respond(channel);
  }
  if (method === "POST" && pathname === "/api/channels/test") return respond(testResult(body as unknown as ChannelInput));
  if ((m = /^\/api\/channels\/([^/]+)\/test$/.exec(pathname)) && method === "POST") {
    const id = m[1];
    const channel = w.channels.find((c) => c.id === id);
    if (!channel) throw new ApiError(404, "not_found", "Channel not found");
    const result = testResult(channel);
    channel.lastDelivery = { status: result.ok ? "sent" : "failed", at: result.at, error: result.ok ? null : result.message, test: true };
    return respond(result);
  }
  if ((m = /^\/api\/channels\/([^/]+)$/.exec(pathname))) {
    const id = m[1];
    const index = w.channels.findIndex((c) => c.id === id);
    if (index < 0) throw new ApiError(404, "not_found", "Channel not found");
    if (method === "PATCH") {
      const current = w.channels[index];
      const merged = { ...{ name: current.name, type: current.type, enabled: current.enabled, recipients: current.recipients }, ...(body as object) } as ChannelInput;
      w.channels[index] = channelFromInput(merged, current);
      w.status.enabledChannels = w.channels.filter((c) => c.enabled).length;
      return respond(w.channels[index]);
    }
    if (method === "DELETE") {
      const [removed] = w.channels.splice(index, 1);
      w.deletedChannels.push({ id: removed.id, name: removed.name });
      w.status.enabledChannels = w.channels.filter((c) => c.enabled).length;
      return undefined as T;
    }
  }

  if (pathname === "/api/admins" || pathname.startsWith("/api/admins/")) return respond(adminsFixture(name, w, method, pathname, body));

  if (method === "GET" && pathname === "/api/settings/email") return respond(w.emailDelivery);
  if (method === "PUT" && pathname === "/api/settings/email") return respond(saveEmailDelivery(w, body));
  if (method === "DELETE" && pathname === "/api/settings/email/microsoft365") return respond(removeMicrosoft365(w));
  if (method === "POST" && pathname === "/api/settings/email/test") return respond(testEmailDelivery(w, body));
  if (method === "GET" && pathname === "/api/settings") return respond(w.settings);
  if (method === "PUT" && pathname === "/api/settings") {
    const next = body as Pick<Settings, "thresholds" | "sourceFailureAlerts">;
    w.settings = {
      ...w.settings,
      ...next,
      thresholds: { ...next.thresholds, certificates: [...new Set([...next.thresholds.certificates, 1])].sort((a, b) => b - a) },
      updatedBy: w.me.email,
      updatedAt: nowIso(),
    };
    return respond(w.settings);
  }

  throw new ApiError(404, "not_found", `No fixture for ${method} ${pathname}`);
}
