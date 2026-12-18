// Cloudflare Access JWT validation (spec 12). Workers with static assets don't receive ctx.access, so the Worker
// verifies the Cf-Access-Jwt-Assertion header itself, with jose and the team's signing keys (decision 50).
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { Me } from "../shared/api.ts";
import { HttpError, adminEmails } from "./lib.ts";
import type { Logger } from "./log.ts";

const JWKS_TIMEOUT_MS = 5_000;
const CLOCK_TOLERANCE_S = 60;

// jose caches the keys (10 minutes) and refetches when a token names an unknown key.
let keySet: { team: string; keys: ReturnType<typeof createRemoteJWKSet> } | null = null;

function signingKeys(team: string): ReturnType<typeof createRemoteJWKSet> {
  if (keySet?.team !== team) {
    keySet = { team, keys: createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`), { timeoutDuration: JWKS_TIMEOUT_MS }) };
  }
  return keySet.keys;
}

/**
 * The signed-in user plus their Access user ID (the token's `sub`). Logs carry the ID, never the email, and every
 * log line still has a user ID.
 */
export type Session = Me & { userId: string | null };

/** Returns the email and user ID in a valid Access token for this application. Throws if the token isn't valid. */
export async function verifyAccessJwt(token: string, team: string, aud: string): Promise<{ email: string; userId: string | null }> {
  const { payload } = await jwtVerify(token, signingKeys(team), {
    issuer: `https://${team}`,
    audience: aud,
    algorithms: ["RS256"],
    clockTolerance: CLOCK_TOLERANCE_S,
  });
  const email = payload["email"];
  if (typeof email !== "string" || !email) throw new Error("The token has no email");
  const sub = payload.sub;
  return { email, userId: typeof sub === "string" && sub ? sub : null };
}

function cookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Admin if listed in ADMIN_EMAILS or added on the Admins page (decision 35). */
export async function roleFor(db: D1Database, env: Env, email: string): Promise<Me["role"]> {
  const normalized = email.toLowerCase();
  if (adminEmails(env).has(normalized)) return "admin";
  const row = await db.prepare("SELECT 1 AS ok FROM admins WHERE email = ?").bind(normalized).first<number>("ok");
  return row ? "admin" : "viewer";
}

/** Returns the signed-in user, or throws 401. Fails closed: any problem with the token is a 401. */
export async function authenticate(request: Request, env: Env, log: Logger): Promise<Session> {
  // Local development only: .dev.vars can set DEV_ACCESS_EMAIL. It's ignored on any other host.
  const host = new URL(request.url).hostname;
  if (env.DEV_ACCESS_EMAIL && LOCAL_HOSTS.has(host)) {
    return { email: env.DEV_ACCESS_EMAIL, role: await roleFor(env.DB, env, env.DEV_ACCESS_EMAIL), userId: "development" };
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion") ?? cookie(request, "CF_Authorization");
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    log.warn("authn_failed", { reason: token ? "access_not_configured" : "missing_token", source_ip: request.headers.get("cf-connecting-ip") });
    throw new HttpError(401, "unauthenticated", "Sign in through Cloudflare Access.");
  }
  let identity: { email: string; userId: string | null };
  try {
    identity = await verifyAccessJwt(token, env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
  } catch (error) {
    log.warn("authn_failed", {
      reason: error instanceof errors.JOSEError ? error.code : "invalid_token",
      source_ip: request.headers.get("cf-connecting-ip"),
      detail: error instanceof Error ? error.message : String(error),
    });
    throw new HttpError(401, "unauthenticated", "Your Access session is invalid or expired. Reload to sign in again.");
  }
  return { ...identity, role: await roleFor(env.DB, env, identity.email) };
}
