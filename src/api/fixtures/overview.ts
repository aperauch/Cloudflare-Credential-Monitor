// GET /api/overview for fixtures, worked out from the fixture world the same way the Worker does.
import { DAY_MS, NEEDS_ACTION, type CredentialType } from "../../../shared/credentials.ts";
import { bucketMs, buckets } from "../../../shared/overview.ts";
import { FIXTURE_NOW } from "../../lib/clock";
import type { AlertKind, OverviewResponse } from "../types";
import { HOUR_MS, iso } from "./build";
import type { World } from "./world";

const MINUTE_MS = 60_000;

export function overviewFixture(w: World, params: URLSearchParams): OverviewResponse {
  const now = FIXTURE_NOW;
  const to = Math.min(Date.parse(params.get("to") ?? "") || now, now);
  const from = Date.parse(params.get("from") ?? "") || to - 7 * DAY_MS;
  const offsetMs = Number(params.get("offset") ?? 0) * MINUTE_MS;
  const activity = buckets(from, to, bucketMs(to - from), offsetMs);
  const usageBuckets = buckets(from, to, Math.max(bucketMs(to - from), HOUR_MS), offsetMs);
  const inRange = (at: string | null) => at !== null && Date.parse(at) >= from && Date.parse(at) < to;

  const creds = w.credentials.filter((c) => !c.removedAt);
  const soon = now + 30 * DAY_MS;
  const expiringSoon = (c: (typeof creds)[number]) =>
    !c.muted && c.status !== "disabled" && c.expiresAt !== null && Date.parse(c.expiresAt) > now && Date.parse(c.expiresAt) <= soon;
  const byType = new Map<CredentialType, OverviewResponse["credentials"]["byType"][number]>();
  for (const c of creds) {
    const t = byType.get(c.type) ?? { type: c.type, total: 0, needsAction: 0, expiringNext30: 0, noExpiry: 0 };
    t.total++;
    if (!c.muted && NEEDS_ACTION.has(c.status)) t.needsAction++;
    if (expiringSoon(c)) t.expiringNext30++;
    if (!c.muted && c.status === "no_expiry") t.noExpiry++;
    byType.set(c.type, t);
  }
  const count = (status: string) => creds.filter((c) => !c.muted && c.status === status).length;

  const series = activity.empty((at) => ({ at, alerts: 0, sent: 0, failed: 0 }));
  const alertsByKind: Partial<Record<AlertKind, number>> = {};
  const messages = new Map<string, { at: string; ok: boolean }>();
  let alertsCreated = 0;
  let alertDeliveriesSent = 0;
  for (const a of w.alerts) {
    if (a.skipReason) continue;
    if (inRange(a.createdAt)) {
      alertsCreated++;
      series[activity.index(a.createdAt)].alerts++;
      alertsByKind[a.kind] = (alertsByKind[a.kind] ?? 0) + 1;
    }
    for (const d of a.deliveries) {
      if (d.status === "pending" || !d.attemptedAt || !inRange(d.attemptedAt)) continue;
      if (d.status === "sent") alertDeliveriesSent++;
      messages.set(`${d.channelId} ${d.attemptedAt}`, { at: d.attemptedAt, ok: d.status === "sent" });
    }
  }
  let messagesSent = 0;
  let messagesFailed = 0;
  for (const m of messages.values()) {
    if (m.ok) messagesSent++;
    else messagesFailed++;
    series[activity.index(m.at)][m.ok ? "sent" : "failed"]++;
  }

  // Scans every 6 hours, the latest one from the world's last run.
  const scans = { total: 0, succeeded: 0, partial: 0, failed: 0 };
  const lastStatus = w.status.lastRun?.status;
  for (let t = Math.floor(now / (6 * HOUR_MS)) * 6 * HOUR_MS; t >= from; t -= 6 * HOUR_MS) {
    if (t >= to) continue;
    scans.total++;
    const latest = t === Math.floor(now / (6 * HOUR_MS)) * 6 * HOUR_MS;
    if (latest && (lastStatus === "partial" || lastStatus === "failed")) scans[lastStatus]++;
    else scans.succeeded++;
  }

  const usageSeries = usageBuckets.empty((at) => ({ at, requests: 0, errors: 0 }));
  const perToken = new Map<string, { id: string; name: string; type: CredentialType; requests: number }>();
  let requests = 0;
  let errors = 0;
  let since: string | null = null;
  for (const c of creds) {
    for (const h of c.usageDetail?.hourly ?? []) {
      if (h.requests === 0) continue;
      if (since === null || h.hour < since) since = h.hour;
      if (Date.parse(h.hour) < Math.floor(from / HOUR_MS) * HOUR_MS || Date.parse(h.hour) >= to) continue;
      requests += h.requests;
      errors += h.errors;
      usageSeries[usageBuckets.index(h.hour)].requests += h.requests;
      usageSeries[usageBuckets.index(h.hour)].errors += h.errors;
      const entry = perToken.get(c.id) ?? { id: c.id, name: c.name ?? "Unnamed token", type: c.type, requests: 0 };
      entry.requests += h.requests;
      perToken.set(c.id, entry);
    }
  }

  const failingSources = w.sources.sources.filter((s) => s.status !== "ok").length;
  return {
    range: { from: iso(from), to: iso(to) },
    generatedAt: iso(now),
    credentials: {
      total: creds.length,
      needsAction: creds.filter((c) => !c.muted && NEEDS_ACTION.has(c.status)).length,
      attention: count("attention"),
      expired: count("expired"),
      expiring: count("expiring"),
      expiringNext30: creds.filter(expiringSoon).length,
      noExpiry: count("no_expiry"),
      muted: creds.filter((c) => c.muted).length,
      disabled: count("disabled"),
      byType: [...byType.values()].sort((a, b) => b.total - a.total),
      nextToExpire: creds
        .flatMap((c) =>
          !c.muted && c.status !== "disabled" && c.expiresAt !== null && Date.parse(c.expiresAt) > now
            ? [{ id: c.id, name: c.name ?? "Unnamed token", type: c.type, scopeLabel: c.scope.label, expiresAt: c.expiresAt, status: c.status }]
            : [],
        )
        .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))
        .slice(0, 10),
      firstSeen: creds.filter((c) => inRange(c.createdAt)).length,
      removed: w.credentials.filter((c) => inRange(c.removedAt)).length,
      expiredInRange: w.credentials.filter((c) => inRange(c.expiresAt)).length,
    },
    activity: {
      bucketMinutes: activity.ms / MINUTE_MS,
      alertsCreated,
      alertsByKind,
      messagesSent,
      messagesFailed,
      alertDeliveriesSent,
      scans,
      series,
    },
    usage: {
      available: since !== null,
      since,
      bucketMinutes: usageBuckets.ms / MINUTE_MS,
      requests,
      errors,
      tokensUsed: perToken.size,
      topTokens: [...perToken.values()].sort((a, b) => b.requests - a.requests).slice(0, 5),
      series: usageSeries,
    },
    // Decision 63: the sign-ins inside the range, from the same 7-day window as the OAuth page.
    oauth: (() => {
      const signIns = w.oauth.signIns;
      const people = signIns.people.filter((p) => Date.parse(p.lastSeenAt) >= from && Date.parse(p.lastSeenAt) < to);
      // The whole 7-day window uses each person's totals; a shorter range counts the listed changes inside it.
      const whole = signIns.window !== null && from <= Date.parse(signIns.window.start) + 2 * 3_600_000;
      const inRange = (at: string) => Date.parse(at) >= from && Date.parse(at) < to;
      return {
        checked: signIns.checked,
        available: signIns.available,
        since: signIns.window?.start ?? null,
        people: people.length,
        requests: people.reduce((n, p) => n + p.requests, 0),
        changes: people.reduce((n, p) => n + (whole ? p.changes : p.recentChanges.filter((c) => inRange(c.at)).length), 0),
        flaggedApps: w.oauth.managedOAuth.apps.filter((a) => a.findings.length > 0).length,
      };
    })(),
    people: { admins: 2, viewers: 2, visitedInRange: now - to < 5 * MINUTE_MS ? (to - from >= 6 * DAY_MS ? 4 : 2) : null },
    sources: { total: w.sources.sources.length, ok: w.sources.sources.length - failingSources, failing: failingSources },
    channels: { total: w.channels.length, enabled: w.channels.filter((c) => c.enabled).length },
  };
}
