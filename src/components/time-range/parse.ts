import { parse } from "chrono-node/en";
import type { ParsedComponents } from "chrono-node";
import { MAX_RANGE_MS, parseDuration } from "../../lib/time-range";
import type { ZoneChoice } from "../../lib/time-zone";

export type ParsedRange = { kind: "relative"; ms: number } | { kind: "fixed"; from: number; to: number };

const DAY = 86_400_000;

/** The component's year, month, and day. A missing one is NaN, so parseRangeText rejects the range. */
const ymd = (c: ParsedComponents): [number, number, number] => [c.get("year") ?? NaN, c.get("month") ?? NaN, c.get("day") ?? NaN];

/** Midnight at the start of a component's day, in the chosen zone. */
function startOfDay(c: ParsedComponents, zone: ZoneChoice): number {
  const [y, m, d] = ymd(c);
  return zone === "utc" ? Date.UTC(y, m - 1, d) : new Date(y, m - 1, d).getTime();
}

/** 11:59 PM, like a day picked in the calendar. */
function endOfDay(c: ParsedComponents, zone: ZoneChoice): number {
  const [y, m, d] = ymd(c);
  return (zone === "utc" ? Date.UTC(y, m - 1, d + 1) : new Date(y, m - 1, d + 1).getTime()) - 60_000;
}

/** A date without a time of day ("yesterday", "Dec 3", "Monday") covers the whole day; "2 days ago" is exact. */
const hasTime = (c: ParsedComponents) => c.isCertain("hour") || c.tags().has("result/relativeDate");

/**
 * Typed custom ranges (decision 44): durations stay relative to now ("3h", "last 2 days"); anything else goes through
 * chrono ("yesterday 9am to now", "since Monday", "Dec 3 to Dec 5", "today"). Returns null if it can't be understood.
 */
export function parseRangeText(text: string, now: number, zone: ZoneChoice, retried = false): ParsedRange | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const ms = parseDuration(trimmed);
  if (ms !== null) return { kind: "relative", ms };

  const results = parse(trimmed, { instant: new Date(now), timezone: zone === "utc" ? 0 : undefined }, { forwardDate: false });
  if (results.length === 0) return null;
  const first = results[0];
  // A weekday alone ("since Monday") means the most recent one; chrono picks the nearest, which can be next week.
  if (!retried && first.start.isCertain("weekday") && !first.start.isCertain("day") && first.start.date().getTime() > now) {
    return parseRangeText(`${trimmed.slice(0, first.index)}last ${trimmed.slice(first.index)}`, now, zone, true);
  }
  // "Dec 3 to Dec 5" is one result with an end; "Dec 3 - now" may come back as two results.
  const end = first.end ?? results[1]?.start;
  const from = hasTime(first.start) ? first.start.date().getTime() : startOfDay(first.start, zone);
  let to: number;
  if (end) to = hasTime(end) ? end.date().getTime() : endOfDay(end, zone);
  else if (/^(since|from|after)\b/i.test(trimmed) || hasTime(first.start)) to = now;
  else to = endOfDay(first.start, zone);
  if (/\b(to|until|through|-)\s*now\s*$/i.test(trimmed)) to = now;

  to = Math.min(to, now);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > MAX_RANGE_MS + DAY) return null;
  return { kind: "fixed", from, to };
}
