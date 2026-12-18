import { parseJson } from "./lib.ts";
import type { SourceStateJson } from "./scan/store.ts";

export interface SourceStateRow {
  source_id: string;
  status: string;
  consecutive_failures: number;
  first_failed_run: string | null;
  last_scanned_at: string | null;
  state: string;
}

export type SourceState = SourceStateRow & { parsed: Partial<SourceStateJson> };

export async function sourceStates(db: D1Database): Promise<Map<string, SourceState>> {
  const rows = (await db.prepare("SELECT * FROM source_state").all<SourceStateRow>()).results;
  return new Map(rows.map((r) => [r.source_id, { ...r, parsed: parseJson<Partial<SourceStateJson>>(r.state, {}) }]));
}

/** Cloudflare IDs of the scanning tokens themselves, so the UI can label them. */
export async function scannerTokenIds(db: D1Database): Promise<Set<string>> {
  const states = await sourceStates(db);
  return new Set([...states.values()].map((s) => s.parsed.token?.id).filter((id): id is string => Boolean(id)));
}
