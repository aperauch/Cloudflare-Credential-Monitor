// Every source the scanner reads: SCAN_SOURCES (Worker secrets) plus the user tokens people add on the Sources
// page, stored encrypted in D1 (decision 56).
import { decryptSecret } from "./crypto.ts";
import { secretValue, sourcesFromEnv, type SourceConfig } from "./lib.ts";

/** Limit on user tokens added on the Sources page; each one is a few API calls per scan. */
export const MAX_DASHBOARD_SOURCES = 200;

interface UserSourceDbRow {
  id: string;
  email: string;
  added_by: string;
  added_at: string;
}

export async function dashboardSources(db: D1Database): Promise<SourceConfig[]> {
  const rows = (await db.prepare("SELECT id, email, added_by, added_at FROM user_sources ORDER BY email").all<UserSourceDbRow>()).results;
  return rows.map((r) => ({
    id: r.id,
    kind: "user",
    label: r.email,
    secret: "",
    origin: "dashboard",
    added: { by: r.added_by, at: r.added_at },
    ownerEmail: r.email,
  }));
}

/** SCAN_SOURCES first, then dashboard sources by email. */
export async function allSources(env: Env): Promise<SourceConfig[]> {
  return [...sourcesFromEnv(env), ...(await dashboardSources(env.DB))];
}

/** AES-GCM additional data for a stored user token: the value only decrypts as this row's token (worker/crypto.ts). */
export const userTokenContext = (sourceId: string) => `user_sources.token_value:${sourceId}`;

/** Every stored (encrypted) dashboard token in one query, so a scan doesn't query once per source. */
export async function storedTokens(db: D1Database): Promise<Map<string, string>> {
  const rows = (await db.prepare("SELECT id, token_value FROM user_sources").all<{ id: string; token_value: string }>()).results;
  return new Map(rows.map((r) => [r.id, r.token_value]));
}

export type SourceToken = { ok: true; value: string } | { ok: false; reason: "missing" | "undecryptable" };

/**
 * The token a source scans with: its Worker secret, or the decrypted D1 copy for dashboard sources. `stored` is the
 * result of `storedTokens()`; without it the row is read on its own.
 */
export async function sourceToken(env: Env, source: SourceConfig, stored?: Map<string, string>): Promise<SourceToken> {
  if (source.origin === "config") {
    const value = secretValue(env, source.secret);
    return value ? { ok: true, value } : { ok: false, reason: "missing" };
  }
  const cipher = stored
    ? stored.get(source.id)
    : await env.DB.prepare("SELECT token_value FROM user_sources WHERE id = ?").bind(source.id).first<string>("token_value");
  if (!cipher) return { ok: false, reason: "missing" };
  try {
    const value = await decryptSecret(env, cipher, userTokenContext(source.id));
    return value ? { ok: true, value } : { ok: false, reason: "missing" };
  } catch {
    // CHANNEL_SECRET_KEY changed or is missing; the owner has to add the token again.
    return { ok: false, reason: "undecryptable" };
  }
}
