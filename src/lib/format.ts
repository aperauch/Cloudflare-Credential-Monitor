// Display formats from docs/ux/ux-spec.md section 4.2. All times use the browser's time zone.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const relativeFormat = new Intl.RelativeTimeFormat("en-US", { numeric: "always" });
const absoluteFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
const utcFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const numberFormat = new Intl.NumberFormat("en-US");

export function formatRelative(iso: string, now: number): string {
  const diff = Date.parse(iso) - now;
  const abs = Math.abs(diff);
  const sign = diff < 0 ? -1 : 1;
  if (abs < MINUTE) return "just now";
  if (abs < HOUR) return relativeFormat.format(sign * Math.floor(abs / MINUTE), "minute");
  if (abs < 48 * HOUR) return relativeFormat.format(sign * Math.floor(abs / HOUR), "hour");
  if (abs <= 365 * DAY) return relativeFormat.format(sign * Math.floor(abs / DAY), "day");
  return relativeFormat.format(sign * Math.floor(abs / (365 * DAY)), "year");
}

export const formatAbsolute = (iso: string) => absoluteFormat.format(new Date(iso));
export const formatDate = (iso: string) => dateFormat.format(new Date(iso));
export const formatTime = (iso: string) => timeFormat.format(new Date(iso));
export const formatNumber = (value: number) => numberFormat.format(value);

/** Tooltip text for a relative time: local absolute time plus UTC (spec 4.2). */
export const formatTimeTooltip = (iso: string) => `${formatAbsolute(iso)} (${utcFormat.format(new Date(iso))} UTC)`;

export function formatGoDuration(duration: string): string {
  if (duration === "forever") return "Never expires";
  const hours = /^(\d+)h$/.exec(duration);
  if (!hours) return duration;
  const h = Number(hours[1]);
  if (h % 8760 === 0) return `${h / 8760 === 1 ? "1 year" : `${h / 8760} years`} (${duration})`;
  if (h % 24 === 0) return `${h / 24 === 1 ? "1 day" : `${h / 24} days`} (${duration})`;
  return duration;
}

export function formatRunDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return "—";
  const seconds = Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function truncateMiddle(value: string, head = 8, tail = 6): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/**
 * Expiry text for a Cloudflare-managed certificate that has no certificate yet (decision 64): still being issued, or
 * never issued (validation timed out).
 */
export const notIssuedLabel = (status: string) => (status === "renewing" ? "Not issued yet" : "Not issued");

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;
}
