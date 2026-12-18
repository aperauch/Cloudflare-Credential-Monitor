import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { Me } from "../shared/api.ts";
import { authenticate } from "./auth.ts";
import { HttpError, isRecord } from "./lib.ts";
import { createLogger, logPath, type LogFields, type Logger } from "./log.ts";

export type AppEnv = { Bindings: Env; Variables: { me: Me; log: Logger } };
export type Ctx = Context<AppEnv>;

const SAFE_METHODS = new Set(["GET", "HEAD"]);

// Writes are admin-only unless listed here (deny by default, decision 50). Anyone can run Scan now (decision 1), and
// anyone can add or remove their own user API token (decision 56); those handlers check that the token is theirs.
const VIEWER_WRITES: { method: string; path: RegExp }[] = [
  { method: "POST", path: /^\/api\/scans$/ },
  { method: "POST", path: /^\/api\/sources\/user-tokens$/ },
  // Only dashboard source IDs (`usr_` + 16 base32 characters), so a future admin route under /api/sources stays closed.
  { method: "DELETE", path: /^\/api\/sources\/usr_[0-9A-HJKMNP-TV-Z]{16}$/ },
];
const viewerMayWrite = (method: string, path: string) => VIEWER_WRITES.some((w) => w.method === method && w.path.test(path));

/** Reason codes for authorization denials. */
export type DenialReason = "missing_role" | "tenant_mismatch" | "policy_denied" | "missing_entitlement";

/**
 * Logs one authorization denial: actor and time come from the request logger and Workers Logs,
 * plus the action, outcome, reason code, affected resource, and source IP. Never the resource's contents.
 */
export function logDenial(c: Ctx, reason: DenialReason, detail: string, fields: LogFields = {}): void {
  c.get("log").warn("authz_denied", {
    action: `${c.req.method} ${logPath(c.req.path)}`,
    outcome: "denied",
    reason_code: reason,
    detail,
    resource: logPath(c.req.path),
    source_ip: c.req.header("cf-connecting-ip") ?? null,
    ...fields,
  });
}

/** Runs first: a request-scoped logger and one access log line per API request. */
export const requestLog = createMiddleware<AppEnv>(async (c, next) => {
  const started = Date.now();
  c.set("log", createLogger({ request_id: c.req.header("cf-ray") ?? crypto.randomUUID(), method: c.req.method, path: logPath(c.req.path) }));
  await next();
  c.get("log").info("api_request", { status: c.res.status, duration_ms: Date.now() - started });
});

export const noStore = createMiddleware<AppEnv>(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

/** Cloudflare Access identity for every API request (spec 12). */
export const authenticateRequest = createMiddleware<AppEnv>(async (c, next) => {
  const { userId, ...me } = await authenticate(c.req.raw, c.env, c.get("log"));
  c.set("me", me);
  c.set("log", c.get("log").child({ user_id: userId, role: me.role }));
  await next();
});

/** CSRF protection on top of the Access cookie (spec 12). Browsers always send Origin on writes. */
export const sameOriginWrites = createMiddleware<AppEnv>(async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    const origin = c.req.header("Origin");
    if (origin !== new URL(c.req.url).origin) {
      logDenial(c, "policy_denied", "bad_origin", { origin: origin ?? null });
      throw new HttpError(403, "bad_origin", "Cross-site requests aren't allowed.");
    }
    const contentType = (c.req.header("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") throw new HttpError(415, "unsupported_media_type", "Send requests as application/json.");
  }
  await next();
});

/** Admin role check for every write that isn't in VIEWER_WRITES (spec 12 "Authorization"). */
export const adminWrites = createMiddleware<AppEnv>(async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method) && !viewerMayWrite(c.req.method, c.req.path)) {
    const me = c.get("me");
    if (me.role !== "admin") {
      logDenial(c, "missing_role", "admin_required");
      throw new HttpError(403, "forbidden", "Only admins can do this. Ask one of the admins listed on the Admins page.");
    }
  }
  await next();
});

/**
 * The request body as a JSON object (parsed at the boundary). Every API write takes an object, so
 * anything else is a 400; handlers then check each field they read, and an unexpected type is a 422, not a crash.
 */
export async function readJson(c: Ctx): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, "bad_request", "The request body isn't valid JSON.");
  }
  if (!isRecord(body)) throw new HttpError(400, "bad_request", "Send the request body as a JSON object.");
  return body;
}
