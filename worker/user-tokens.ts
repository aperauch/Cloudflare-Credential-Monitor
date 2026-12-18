// Checks a user API token that someone pastes on the Sources page before it's stored (decision 56). Every rejection
// is a field error that says what to change in the token's User policy in the Cloudflare dashboard.
import { HttpError, validation } from "./lib.ts";
import { CloudflareApiError, CloudflareClient } from "./scan/cloudflare.ts";

export interface InspectedToken {
  tokenId: string;
  expiresAt: string;
  userId: string;
  email: string;
}

export interface TokenPolicy {
  effect?: string;
  permission_groups?: { name?: string }[];
  resources?: Record<string, unknown>;
}

/**
 * Least privilege (spec 12): a dashboard token may hold only these permissions, on the user's own resources. The
 * names are Cloudflare's permission group names (fundamentals/api/reference/permissions).
 */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["API Tokens Read", "User Details Read"]);

/**
 * What a token can do beyond the two read permissions, for messages; empty when it's least privilege. Fails closed:
 * a missing or empty policy list counts as a problem. Deny policies only take access away, so they're ignored.
 */
export function extraAccess(policies: TokenPolicy[] | undefined): string[] {
  if (!Array.isArray(policies) || policies.length === 0) return ["permissions that couldn't be read"];
  const allows = policies.filter((p) => p.effect !== "deny");
  const extra = allows
    .flatMap((p) => p.permission_groups ?? [])
    .map((g) => g.name ?? "an unnamed permission")
    .filter((name) => !ALLOWED_PERMISSIONS.has(name));
  const outside = allows.some((p) => Object.keys(p.resources ?? {}).some((key) => !key.startsWith("com.cloudflare.api.user")));
  return [...new Set(extra), ...(outside ? ["access to accounts or zones"] : [])];
}

const EDIT_STEPS = "open My Profile > API Tokens in the Cloudflare dashboard, select Edit on the token";
const SAVE_STEPS = "then select Continue to summary and Update token. The token value doesn't change, so paste the same token here again.";

export const TOKEN_MESSAGES = {
  empty: "Paste the token.",
  format: "That doesn't look like an API token. Copy the whole value again, with no spaces.",
  accountToken:
    "This is an account API token (it starts with cfat_). Create a user API token in My Profile > API Tokens instead; user tokens start with cfut_.",
  rejected:
    "Cloudflare didn't accept this token. Copy the whole value again. If it's an account API token, create a user API token in My Profile > API Tokens instead.",
  userDetails: `This token can't read your user details, so the monitor can't tell whose tokens these are. To fix it, ${EDIT_STEPS}, and in its User policy set User Details to Read, ${SAVE_STEPS}`,
  apiTokens: `This token can't read your API tokens. To fix it, ${EDIT_STEPS}, and in its User policy set API Tokens to Read, ${SAVE_STEPS}`,
  noExpiry:
    "This token never expires. The monitor only takes tokens with an end date, so it can remind you to replace them. Edit the token in My Profile > API Tokens and give it an end date, or create a new one with 1 year under Token expiration, then paste it here.",
  widened:
    "Edit the token in My Profile > API Tokens so it only has API Tokens Read and User Details Read in a User policy, then select Scan now. Or select Replace token and add a new read-only token.",
} as const;

export const tooBroadMessage = (extra: string[]) =>
  `This token can do more than the monitor needs (${extra.slice(0, 3).join(", ")}${extra.length > 3 ? `, and ${extra.length - 3} more` : ""}). Create a user API token with only API Tokens Read and User Details Read in a User policy.`;

const unavailable = () => new HttpError(502, "cloudflare_unavailable", "Couldn't reach the Cloudflare API to check the token. Try again in a minute.");
const tokenError = (message: string) => validation({ token: message }, message);
/** Only Cloudflare's own failures (timeouts, 429, 5xx) are "unavailable"; anything else is a bug and propagates. */
const isTransient = (e: unknown) => e instanceof CloudflareApiError && (e.status === null || e.status === 429 || e.status >= 500);
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** Cheap checks before calling Cloudflare. Returns a field message, or null when the value could be a token. */
export function tokenFormatProblem(token: string): string | null {
  if (!token) return TOKEN_MESSAGES.empty;
  if (/\s/.test(token) || token.length < 20 || token.length > 400) return TOKEN_MESSAGES.format;
  if (token.startsWith("cfat_")) return TOKEN_MESSAGES.accountToken;
  return null;
}

interface TokenDetails {
  id: string;
  status: string;
  expires_on?: string | null;
  policies?: TokenPolicy[];
}

/** Verifies the token, reads its owner, and makes sure it can list tokens and has only the two read permissions. */
export async function inspectUserToken(token: string): Promise<InspectedToken> {
  // Someone is waiting on this request, so fail faster than the scan does.
  const api = new CloudflareClient(token, undefined, { attempts: 2, timeoutMs: 8_000 });
  const call = async <T>(path: string, rejected: string): Promise<T> => {
    try {
      return (await api.get<T>(path)).result;
    } catch (error) {
      if (isTransient(error)) throw unavailable();
      if (error instanceof CloudflareApiError) throw tokenError(rejected);
      throw error;
    }
  };

  const verified = await call<{ id?: unknown; status?: unknown; expires_on?: string | null }>("/user/tokens/verify", TOKEN_MESSAGES.rejected);
  if (!nonEmpty(verified.id)) throw tokenError(TOKEN_MESSAGES.rejected);
  if (verified.status !== "active") {
    throw tokenError(`This token is ${String(verified.status)} in Cloudflare. Turn it back on in My Profile > API Tokens, or create a new one.`);
  }

  const user = await call<{ id?: unknown; email?: unknown }>("/user", TOKEN_MESSAGES.userDetails);
  if (!nonEmpty(user.id) || !nonEmpty(user.email)) throw tokenError(TOKEN_MESSAGES.userDetails);

  // The token's own details need API Tokens Read, the same permission the scan uses to list tokens.
  const details = await call<TokenDetails>(`/user/tokens/${encodeURIComponent(verified.id)}`, TOKEN_MESSAGES.apiTokens);
  if (details.id !== verified.id) throw tokenError(TOKEN_MESSAGES.apiTokens);
  const extra = extraAccess(details.policies);
  if (extra.length > 0) throw tokenError(tooBroadMessage(extra));

  // Every stored secret has a rotation schedule; for a token, that's its expiry.
  const expiresAt = details.expires_on ?? verified.expires_on ?? null;
  if (!expiresAt) throw tokenError(TOKEN_MESSAGES.noExpiry);

  return { tokenId: verified.id, expiresAt, userId: user.id, email: user.email.toLowerCase() };
}
