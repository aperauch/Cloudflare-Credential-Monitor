import { useSyncExternalStore } from "react";
import type { SortKey } from "./filtering";

// Optional Credentials columns, chosen from the gear menu like the dashboard's token list (decision 38).
export type OptionalColumn = "scope" | "lastUsed" | "usage" | "permissions" | "created" | "modified" | "createdBy";

export const OPTIONAL_COLUMNS: { key: OptionalColumn; label: string; sort?: SortKey; colClass: string }[] = [
  { key: "scope", label: "Scope", sort: "scope", colClass: "w-[168px]" },
  { key: "lastUsed", label: "Last used", sort: "last_used", colClass: "w-[168px]" },
  { key: "usage", label: "Usage (7 days)", sort: "usage", colClass: "w-[144px]" },
  { key: "permissions", label: "Permissions", colClass: "w-[240px]" },
  { key: "created", label: "Created", sort: "created", colClass: "w-[120px]" },
  { key: "modified", label: "Modified", sort: "modified", colClass: "w-[120px]" },
  { key: "createdBy", label: "Created by", colClass: "w-[208px]" },
];

const WIDTH: Record<OptionalColumn, number> = { scope: 168, lastUsed: 168, usage: 144, permissions: 240, created: 120, modified: 120, createdBy: 208 };
const DEFAULT: OptionalColumn[] = ["scope", "lastUsed", "usage"];
const KEY = "cem.credential-columns";
const CHANGE = "cem-columns-change";

function read(): OptionalColumn[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as unknown;
    if (Array.isArray(saved)) return OPTIONAL_COLUMNS.map((c) => c.key).filter((k) => saved.includes(k));
  } catch {
    // Fall back to the defaults.
  }
  return DEFAULT;
}

let cache: { raw: string | null | undefined; value: OptionalColumn[] } = { raw: undefined, value: DEFAULT };
function snapshot(): OptionalColumn[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  if (raw !== cache.raw) cache = { raw, value: read() };
  return cache.value;
}

export function useColumns(): [OptionalColumn[], (next: OptionalColumn[]) => void] {
  const columns = useSyncExternalStore(
    (onChange) => {
      window.addEventListener(CHANGE, onChange);
      return () => window.removeEventListener(CHANGE, onChange);
    },
    snapshot,
    () => DEFAULT,
  );
  const set = (next: OptionalColumn[]) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Not remembered when storage is unavailable.
    }
    window.dispatchEvent(new Event(CHANGE));
  };
  return [columns, set];
}

/** Minimum table width for the chosen columns, so the table scrolls sideways instead of squeezing Name. */
export function minWidthClass(columns: OptionalColumn[]): string {
  // Status, Name (at least 240), Expires, actions, plus the optional columns. 1100 fits the content area at 1440px.
  const total = 152 + 240 + 168 + 56 + columns.reduce((n, c) => n + WIDTH[c], 0);
  if (total <= 1100) return "xl:min-w-0";
  if (total <= 1300) return "xl:min-w-[1300px]";
  if (total <= 1500) return "xl:min-w-[1500px]";
  if (total <= 1700) return "xl:min-w-[1700px]";
  return "xl:min-w-[1900px]";
}
