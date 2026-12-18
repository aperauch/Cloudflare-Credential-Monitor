// Sample token usage for fixtures (decision 37). Neutral data: documentation IP ranges and example clients.
import { HOUR_MS } from "../../../shared/credentials.ts";
import { classifyIp } from "../../../shared/network.ts";
import { FIXTURE_NOW } from "../../lib/clock";
import type { UsageDetail, UsageSummary } from "../types";
import { hexId, rng } from "./build";

export const USAGE_END = Math.floor((FIXTURE_NOW - HOUR_MS) / HOUR_MS) * HOUR_MS;
export const USAGE_START = USAGE_END - 168 * HOUR_MS;
export const USAGE_WINDOW = { start: new Date(USAGE_START).toISOString(), end: new Date(USAGE_END).toISOString() };

interface Caller {
  ip: string;
  client: string | null;
  share: number;
}

const PROFILES: Caller[][] = [
  [{ ip: "2a06:98c0:3600::103", client: null, share: 1 }],
  [{ ip: "203.0.113.24", client: "Terraform provider 5.2.0", share: 1 }],
  [
    { ip: "198.51.100.7", client: "Python requests 2.32.3", share: 0.7 },
    { ip: "198.51.100.61", client: "Python requests 2.32.3", share: 0.3 },
  ],
  [
    { ip: "2606:4700:110:8a2::4", client: "Wrangler 4.130.0", share: 0.6 },
    { ip: "203.0.113.90", client: "curl 8.7.1", share: 0.4 },
  ],
];

const ACTIONS = [
  { method: "GET", path: "/zones/{zone}/dns_records", action: "List DNS Records" },
  { method: "GET", path: "/accounts/{account}/workers/scripts", action: "List Worker scripts" },
  { method: "PUT", path: "/accounts/{account}/workers/scripts/edge-router", action: "Upload Worker script" },
  { method: "POST", path: "/zones/{zone}/purge_cache", action: "Purge cache" },
  { method: "GET", path: "/zones/{zone}/ssl/certificate_packs", action: "List Certificate Packs" },
];

/** Usage for a fixture token: none when it hasn't been used for a week, otherwise a steady or bursty pattern. */
export function fixtureUsage(seed: number, lastUsedHoursAgo: number | null | undefined, accountId: string): { summary: UsageSummary; detail: UsageDetail } {
  const random = rng(seed * 7 + 3);
  // Hours since the last use within the week, or null when the token was idle all week.
  const lastUsed = lastUsedHoursAgo !== null && lastUsedHoursAgo !== undefined && lastUsedHoursAgo <= 168 ? lastUsedHoursAgo : null;
  const callers = PROFILES[seed % PROFILES.length];
  const rate = 1 + (seed % 6) * 2;
  const bursty = seed % 3 === 0;
  const lastHourIndex = lastUsed === null ? -1 : 167 - Math.max(0, Math.floor(lastUsed - 1));

  const hourly = Array.from({ length: 168 }, (_, i) => {
    const hour = new Date(USAGE_START + i * HOUR_MS).toISOString();
    if (i > lastHourIndex) return { hour, requests: 0, errors: 0 };
    const base = bursty ? (random() < 0.12 ? rate * 12 : random() < 0.5 ? 0 : 1) : Math.round(rate * (0.6 + random() * 0.8));
    const requests = Math.max(0, base);
    return { hour, requests, errors: requests > 0 && random() < 0.04 ? 1 : 0 };
  });
  const requests = hourly.reduce((n, h) => n + h.requests, 0);
  const errors = hourly.reduce((n, h) => n + h.errors, 0);
  const series = Array.from({ length: 42 }, (_, b) => hourly.slice(b * 4, b * 4 + 4).reduce((n, h) => n + h.requests, 0));
  const lastMs = lastUsed === null ? null : FIXTURE_NOW - lastUsed * HOUR_MS;

  // Requests only happen up to the last use, so lastMs is set whenever there are requests.
  const ips = requests && lastMs !== null
    ? callers.map((c, i) => ({
        ip: c.ip,
        network: classifyIp(c.ip),
        requests: Math.round(requests * c.share),
        errors: i === 0 ? errors : 0,
        lastAt: new Date(lastMs - i * 5 * HOUR_MS).toISOString(),
        client: c.client,
      }))
    : [];
  const recent = requests && lastMs !== null
    ? Array.from({ length: Math.min(12, requests) }, (_, i) => {
        const caller = callers[i % callers.length];
        const action = ACTIONS[(seed + i) % ACTIONS.length];
        const failed = i === 4 && errors > 0;
        return {
          at: new Date(lastMs - i * 37 * 60_000).toISOString(),
          ip: caller.ip,
          network: classifyIp(caller.ip),
          method: action.method,
          path: action.path.replace("{zone}", hexId(seed + 11)).replace("{account}", accountId),
          status: failed ? 403 : 200,
          rayId: hexId(seed * 13 + i, 16),
          client: caller.client,
          action: action.action,
        };
      })
    : [];

  return {
    summary: {
      requests,
      series,
      ipCount: ips.length,
      last: recent[0] ? { at: recent[0].at, ip: recent[0].ip, network: recent[0].network, client: recent[0].client, rayId: recent[0].rayId } : null,
    },
    detail: {
      available: true,
      reason: null,
      window: USAGE_WINDOW,
      requests,
      errors,
      hourly,
      ips,
      clients: callers.filter(() => requests > 0).map((c) => ({ client: c.client, requests: Math.round(requests * c.share) })),
      recent,
    },
  };
}
