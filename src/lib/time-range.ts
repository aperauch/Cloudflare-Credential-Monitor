import { intlZone, type ZoneChoice } from "./time-zone";

// Time ranges for the Overview (decision 42), matching the Cloudflare dashboard's presets.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const PRESETS = [
  // The Cloudflare dashboard's presets (decision 49). Links with older keys such as 72h still work as typed durations.
  { key: "30m", label: "Last 30 minutes", ms: 30 * MINUTE },
  { key: "1h", label: "Last 1 hour", ms: HOUR },
  { key: "6h", label: "Last 6 hours", ms: 6 * HOUR },
  { key: "12h", label: "Last 12 hours", ms: 12 * HOUR },
  { key: "24h", label: "Last 24 hours", ms: 24 * HOUR },
  { key: "7d", label: "Last 7 days", ms: 7 * DAY },
  { key: "14d", label: "Last 14 days", ms: 14 * DAY },
  { key: "30d", label: "Last 30 days", ms: 30 * DAY },
] as const;

export const DEFAULT_PRESET = "7d";
/** Alert history is kept 365 days. */
export const MAX_RANGE_MS = 365 * DAY;

export interface TimeRange {
  /** Preset key, or null for a custom range. */
  preset: string | null;
  label: string;
  from: number;
  to: number;
}

/**
 * "Dec 3, 9:00 AM – Dec 5, 5:30 PM", or "Dec 3, 2026 – Dec 5, 2026" for whole days (midnight to 11:59 PM or the next
 * midnight), with " UTC" in UTC.
 */
export function customLabel(from: number, to: number, zone: ZoneChoice = "local"): string {
  const timeZone = intlZone(zone);
  const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone }).format(new Date(ms));
  const wholeDays = clock(from) === "00:00" && (clock(to) === "23:59" || clock(to) === "00:00");
  const format = new Intl.DateTimeFormat(
    "en-US",
    wholeDays ? { month: "short", day: "numeric", year: "numeric", timeZone } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone },
  );
  // A range that ends at midnight covers the day before.
  const lastDay = wholeDays && clock(to) === "00:00" ? to - 60_000 : to;
  return `${format.format(new Date(from))} – ${format.format(new Date(lastDay))}${zone === "utc" ? " UTC" : ""}`;
}

/** Reads `?range=7d` or `?from=ISO&to=ISO`; anything invalid falls back to the last 7 days. */
export function rangeFromParams(params: URLSearchParams, now: number, zone: ZoneChoice = "local"): TimeRange {
  const from = Date.parse(params.get("from") ?? "");
  const to = Date.parse(params.get("to") ?? "");
  if (Number.isFinite(from) && Number.isFinite(to) && from < to && to - from <= MAX_RANGE_MS) {
    return { preset: null, label: customLabel(from, to, zone), from, to: Math.min(to, now) };
  }
  const key = params.get("range");
  const preset = PRESETS.find((p) => p.key === key);
  if (preset) return { preset: preset.key, label: preset.label, from: now - preset.ms, to: now };
  // A typed duration such as "3h" is also relative to now.
  const ms = key ? parseDuration(key) : null;
  if (key && ms !== null) return { preset: durationKey(ms), label: durationLabel(ms), from: now - ms, to: now };
  const fallback = PRESETS.find((p) => p.key === DEFAULT_PRESET) ?? PRESETS[0];
  return { preset: fallback.key, label: fallback.label, from: now - fallback.ms, to: now };
}

/** 3 hours → "3h", 90 minutes → "90m", 2 days → "2d". */
export function durationKey(ms: number): string {
  if (ms % DAY === 0) return `${ms / DAY}d`;
  if (ms % HOUR === 0) return `${ms / HOUR}h`;
  return `${Math.max(1, Math.round(ms / MINUTE))}m`;
}

export function durationLabel(ms: number): string {
  const key = durationKey(ms);
  const known = PRESETS.find((p) => p.key === key);
  if (known) return known.label;
  const n = Number(key.slice(0, -1));
  const unit = { d: "day", h: "hour", m: "minute" }[key.slice(-1) as "d" | "h" | "m"];
  return `Last ${n} ${unit}${n === 1 ? "" : "s"}`;
}

const UNITS: [RegExp, number][] = [
  [/^(m|min|mins|minute|minutes)$/, MINUTE],
  [/^(h|hr|hrs|hour|hours)$/, HOUR],
  [/^(d|day|days)$/, DAY],
  [/^(w|wk|wks|week|weeks)$/, 7 * DAY],
];

/** "3h", "3 hours", "90m", "2 days", "1w", "last 3 hours", "past day", "last week" → milliseconds, or null. */
export function parseDuration(text: string): number | null {
  const match = /^\s*(?:(?:last|past)\s+)?(\d+(?:\.\d+)?)?\s*([a-z]+)\s*$/i.exec(text);
  if (!match) return null;
  // A unit without a number ("last week") means 1, but only after "last" or "past".
  if (match[1] === undefined && !/^\s*(last|past)\s/i.test(text)) return null;
  const amount = Number(match[1] ?? 1);
  const unit = UNITS.find(([pattern]) => pattern.test(match[2].toLowerCase()));
  if (!unit || amount <= 0) return null;
  const ms = amount * unit[1];
  return ms <= MAX_RANGE_MS ? ms : null;
}
