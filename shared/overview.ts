// Chart buckets for GET /api/overview (decision 42), shared by the Worker and the dashboard fixtures.
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** About 30 to 170 bars for every preset, like the Cloudflare dashboard's charts. */
export function bucketMs(spanMs: number): number {
  if (spanMs <= HOUR_MS) return MINUTE_MS;
  if (spanMs <= 6 * HOUR_MS) return 5 * MINUTE_MS;
  if (spanMs <= 24 * HOUR_MS) return 15 * MINUTE_MS;
  if (spanMs <= 7 * DAY_MS) return HOUR_MS;
  if (spanMs <= 31 * DAY_MS) return 6 * HOUR_MS;
  return DAY_MS;
}

export interface Buckets {
  ms: number;
  start: number;
  count: number;
  index: (iso: string) => number;
  empty: <T>(make: (at: string) => T) => T[];
}

/** Buckets aligned to the viewer's local clock (`offsetMs` = UTC offset): whole minutes, hours, or local midnight. */
export function buckets(from: number, to: number, ms: number, offsetMs: number): Buckets {
  const start = Math.floor((from + offsetMs) / ms) * ms - offsetMs;
  const count = Math.max(1, Math.ceil((to - start) / ms));
  return {
    ms,
    start,
    count,
    index: (iso) => Math.min(count - 1, Math.max(0, Math.floor((Date.parse(iso) - start) / ms))),
    empty: (make) => Array.from({ length: count }, (_, i) => make(new Date(start + i * ms).toISOString())),
  };
}
