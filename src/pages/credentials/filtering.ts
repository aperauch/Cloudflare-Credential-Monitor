import { TYPE_LABEL, TYPE_PAGES } from "../../../shared/labels.ts";
import { NEEDS_ACTION, compareUrgency, type CredentialStatus, type CredentialType } from "../../../shared/credentials.ts";
import type { CredentialRow } from "../../api/types";

export type View = "action" | "no-expiry" | "muted" | "all";
export type SortKey = "urgency" | "name" | "scope" | "expires" | "last_used" | "usage" | "created" | "modified";

export const VIEWS: { value: View; label: string }[] = [
  { value: "action", label: "Needs action" },
  { value: "no-expiry", label: "No expiry" },
  { value: "muted", label: "Muted" },
  { value: "all", label: "All" },
];

export const STATUS_OPTIONS: { value: CredentialStatus; label: string }[] = [
  { value: "attention", label: "Needs attention" },
  { value: "expired", label: "Expired" },
  { value: "expiring", label: "Expiring" },
  { value: "renewing", label: "Renewing" },
  { value: "ok", label: "OK" },
  { value: "no_expiry", label: "No expiry" },
  { value: "disabled", label: "Disabled" },
];

const TYPE_ORDER = TYPE_PAGES.flatMap((p) => p.types);

/** Type filter choices; on a type page, only that page's types (decision 42). */
export function typeOptions(types?: CredentialType[]): { value: CredentialType; label: string }[] {
  return TYPE_ORDER.filter((t) => !types || types.includes(t)).map((t) => ({ value: t, label: `${TYPE_LABEL[t]}s` }));
}

export interface Filters {
  q: string;
  types: string[];
  scopes: string[];
  statuses: string[];
}

export function matchesFilters(row: CredentialRow, f: Filters): boolean {
  if (f.q) {
    const q = f.q.toLowerCase();
    if (!row.searchText.includes(q) && !(row.name ?? "").toLowerCase().includes(q)) return false;
  }
  if (f.types.length && !f.types.includes(row.type)) return false;
  if (f.scopes.length && !f.scopes.includes(row.scope.id)) return false;
  return true;
}

export function inView(row: CredentialRow, view: View, statuses: string[]): boolean {
  switch (view) {
    case "action":
      return !row.muted && NEEDS_ACTION.has(row.status);
    case "no-expiry":
      return !row.muted && row.status === "no_expiry";
    case "muted":
      return row.muted;
    case "all":
      return statuses.length === 0 || statuses.includes(row.status);
  }
}

const nullsLast = (a: string | null, b: string | null, dir: number) => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (Date.parse(a) - Date.parse(b)) * dir;
};

export function sortRows(rows: CredentialRow[], key: SortKey, direction: "asc" | "desc"): CredentialRow[] {
  const dir = direction === "asc" ? 1 : -1;
  const sorted = [...rows];
  switch (key) {
    case "urgency":
      sorted.sort((a, b) => compareUrgency(a, b) * dir);
      break;
    case "name":
      sorted.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") * dir);
      break;
    case "scope":
      sorted.sort((a, b) => (a.scope.label ?? a.scope.id).localeCompare(b.scope.label ?? b.scope.id) * dir || compareUrgency(a, b));
      break;
    case "expires":
      sorted.sort((a, b) => nullsLast(a.expiresAt, b.expiresAt, dir) || (a.name ?? "").localeCompare(b.name ?? ""));
      break;
    case "last_used":
      sorted.sort((a, b) => nullsLast(a.lastUsedAt, b.lastUsedAt, dir) || (a.name ?? "").localeCompare(b.name ?? ""));
      break;
    case "usage":
      // Credentials without usage data (certificates, service tokens, unread accounts) sort last either way.
      sorted.sort(
        (a, b) =>
          (a.usage === null ? 1 : 0) - (b.usage === null ? 1 : 0) ||
          ((a.usage?.requests ?? 0) - (b.usage?.requests ?? 0)) * dir ||
          (a.name ?? "").localeCompare(b.name ?? ""),
      );
      break;
    case "created":
      sorted.sort((a, b) => nullsLast(a.createdAt, b.createdAt, dir) || (a.name ?? "").localeCompare(b.name ?? ""));
      break;
    case "modified":
      sorted.sort((a, b) => nullsLast(a.modifiedAt, b.modifiedAt, dir) || (a.name ?? "").localeCompare(b.name ?? ""));
      break;
  }
  return sorted;
}
