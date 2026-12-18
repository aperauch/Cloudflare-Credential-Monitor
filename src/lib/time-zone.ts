import { useCallback, useSyncExternalStore } from "react";

/** Time zone for the Overview's time range and charts (decision 44). Remembered in this browser. */
export type ZoneChoice = "local" | "utc";

const KEY = "cem.timeZone";
const listeners = new Set<() => void>();

function read(): ZoneChoice {
  try {
    return localStorage.getItem(KEY) === "utc" ? "utc" : "local";
  } catch {
    return "local";
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useZoneChoice(): [ZoneChoice, (zone: ZoneChoice) => void] {
  const zone = useSyncExternalStore(subscribe, read, () => "local" as const);
  const setZone = useCallback((next: ZoneChoice) => {
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Private mode: the choice lasts until reload.
    }
    listeners.forEach((l) => l());
  }, []);
  return [zone, setZone];
}

/** IANA name: "UTC", or the browser's zone such as "America/New_York". */
export const zoneId = (zone: ZoneChoice) => (zone === "utc" ? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone);

/** Minutes east of UTC right now, for chart bucket alignment. */
export const zoneOffsetMinutes = (zone: ZoneChoice) => (zone === "utc" ? 0 : -new Date().getTimezoneOffset());

/** Intl `timeZone` option: undefined means the browser's zone. */
export const intlZone = (zone: ZoneChoice) => (zone === "utc" ? "UTC" : undefined);

function zoneName(style: "long" | "short"): string | undefined {
  return new Intl.DateTimeFormat("en-US", { timeZoneName: style }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value;
}

/** "Eastern Standard Time (EST)", or "Coordinated Universal Time (UTC)". */
export function zoneLongLabel(zone: ZoneChoice): string {
  if (zone === "utc") return "Coordinated Universal Time (UTC)";
  const long = zoneName("long");
  const short = zoneName("short");
  return long && short && long !== short ? `${long} (${short})` : (long ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** "Local (EST)" or "UTC", for the switch. */
export function zoneShortLabel(zone: ZoneChoice): string {
  return zone === "utc" ? "UTC" : `Local (${zoneName("short") ?? "browser"})`;
}
