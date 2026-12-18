// Managed OAuth settings of Access applications (decision 61). Access issues each OAuth client a short-lived access
// token and a refresh token (the grant) that lasts for the app's grant session. Cloudflare recommends 5–15 minute access
// tokens and grant sessions of 1–2 weeks for CLI and agent clients (Access docs, "Managed OAuth").
import { DAY_MS, HOUR_MS } from "./credentials.ts";

const MINUTE_MS = 60_000;

/** Longest grant session Cloudflare recommends: 2 weeks. */
export const MAX_GRANT_MS = 14 * DAY_MS;
/** Longest access token lifetime Cloudflare recommends: 15 minutes, also the default. */
export const MAX_ACCESS_TOKEN_MS = 15 * MINUTE_MS;

export type OAuthFinding = "long_grant" | "long_access_token";

const UNIT_MS: Readonly<Record<string, number>> = { ns: 1e-6, us: 1e-3, "µs": 1e-3, ms: 1, s: 1000, m: MINUTE_MS, h: HOUR_MS };
const PART = /(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/y;

/** A duration as Access stores it ("730h", "15m", "2h45m") in milliseconds, or null when it isn't one. */
export function parseDuration(value: string | null): number | null {
  if (!value) return null;
  let total = 0;
  for (let i = 0; i < value.length; ) {
    PART.lastIndex = i;
    const match = PART.exec(value);
    const unit = match?.[2] === undefined ? undefined : UNIT_MS[match[2]];
    if (!match || unit === undefined) return null;
    total += Number(match[1]) * unit;
    i = PART.lastIndex;
  }
  return total > 0 ? total : null;
}

/** Settings longer than Cloudflare recommends. A setting left at Cloudflare's default isn't a finding. */
export function oauthFindings(app: { grantDuration: string | null; accessTokenLifetime: string | null }): OAuthFinding[] {
  const grant = parseDuration(app.grantDuration);
  const token = parseDuration(app.accessTokenLifetime);
  return [
    ...(grant !== null && grant > MAX_GRANT_MS ? (["long_grant"] as const) : []),
    ...(token !== null && token > MAX_ACCESS_TOKEN_MS ? (["long_access_token"] as const) : []),
  ];
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/**
 * "730h" → "about 30 days (730h)", "336h" → "14 days (336h)", "2h45m" → "2 hours 45 minutes", "15m" → "15 minutes",
 * null → `fallback`. Anything that isn't whole minutes is shown as stored.
 */
export function formatOAuthDuration(value: string | null, fallback = "Default"): string {
  if (value === null) return fallback;
  const ms = parseDuration(value);
  if (ms === null) return value;
  if (ms >= 2 * DAY_MS) {
    const days = ms / DAY_MS;
    return Number.isInteger(days) ? `${plural(days, "day")} (${value})` : `about ${plural(Math.round(days), "day")} (${value})`;
  }
  if (ms % MINUTE_MS !== 0) return value;
  const hours = Math.floor(ms / HOUR_MS);
  const minutes = (ms % HOUR_MS) / MINUTE_MS;
  return [hours ? plural(hours, "hour") : "", minutes ? plural(minutes, "minute") : ""].filter(Boolean).join(" ");
}
