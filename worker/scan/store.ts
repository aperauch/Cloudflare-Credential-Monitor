// Writes one source's scan to D1 (spec 4.2 "Scan results", 4.3 "Partial" and "Removed").
import type { ManagedOAuthAppSettings } from "../../shared/api.ts";
import { batch, nowIso, parseJson, stableId, type SourceConfig } from "../lib.ts";
import { CREDENTIAL_TYPE, type NormalizedCredential, type ResourceType, type SourceScan } from "./collect.ts";

type CoverageResource = SourceStateJson["coverage"][number]["resources"][number];
const RESOURCE_ORDER = Object.keys(CREDENTIAL_TYPE);

/** Source status from its coverage, the same rule as a full scan: required resources only. */
function statusFromCoverage(resources: CoverageResource[]): "ok" | "partial" | "failing" {
  const required = resources.filter((r) => !r.optional);
  const failed = required.filter((r) => !r.ok || (r.zonesTotal !== undefined && (r.zonesOk ?? 0) < r.zonesTotal));
  if (required.length > 0 && required.every((r) => !r.ok)) return "failing";
  return failed.length > 0 ? "partial" : "ok";
}

export interface SourceStateJson {
  label: string;
  kind: "account" | "user";
  secretName: string;
  userEmail: string | null;
  token: { id: string; status: string; expiresAt: string | null } | null;
  coverage: {
    accountId: string;
    accountName: string;
    resources: {
      type: string;
      ok: boolean;
      count: number | null;
      zonesOk?: number;
      zonesTotal?: number;
      error: string | null;
      optional?: boolean;
      httpStatus?: number | null;
    }[];
  }[];
  lastError: { message: string; httpStatus: number | null; hint: string } | null;
  members: string[] | null;
  /**
   * Account sources: Access applications with managed OAuth (decision 61). Null when the token can't read Access
   * applications; absent until a full scan has tried.
   */
  oauthApps?: ManagedOAuthAppSettings[] | null;
}

export const credentialId = (type: string, scopeId: string, cloudflareId: string) => stableId("crd", `${type}:${scopeId}:${cloudflareId}`);

const UPSERT = `INSERT INTO credentials (
  id, type, cloudflare_id, scope_kind, scope_id, scope_label, account_id, zone_id, zone_name, source_id,
  name, identifier, expires_at, last_used_at, created_at, cloudflare_state, owner, details, search_text,
  first_seen_at, last_seen_at, removed_at, not_refreshed
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
ON CONFLICT (id) DO UPDATE SET
  scope_label = excluded.scope_label, zone_id = excluded.zone_id, zone_name = excluded.zone_name,
  source_id = excluded.source_id, name = excluded.name, identifier = excluded.identifier,
  expires_at = excluded.expires_at, last_used_at = excluded.last_used_at, created_at = excluded.created_at,
  cloudflare_state = excluded.cloudflare_state, owner = excluded.owner, details = excluded.details,
  search_text = excluded.search_text, last_seen_at = excluded.last_seen_at, removed_at = NULL, removed_reason = NULL,
  not_refreshed = NULL`;

async function upsert(db: D1Database, sourceId: string, credential: NormalizedCredential, now: string): Promise<{ id: string; statement: D1PreparedStatement }> {
  const id = await credentialId(credential.type, credential.scopeId, credential.cloudflareId);
  return {
    id,
    statement: db
      .prepare(UPSERT)
      .bind(
        id,
        credential.type,
        credential.cloudflareId,
        credential.scopeKind,
        credential.scopeId,
        credential.scopeLabel,
        credential.accountId,
        credential.zoneId,
        credential.zoneName,
        sourceId,
        credential.name,
        credential.identifier,
        credential.expiresAt,
        credential.lastUsedAt,
        credential.createdAt,
        credential.cloudflareState,
        credential.owner,
        JSON.stringify(credential.details),
        credential.searchText,
        now,
        now,
      ),
  };
}

/**
 * Returns how many credentials the source returned. `only` (decision 45) is the resource set of a scoped scan:
 * only those types are refreshed, and the source's coverage for other types is kept.
 */
export async function storeSource(
  db: D1Database,
  runId: string,
  scan: SourceScan,
  startSeq: number,
  only: ReadonlySet<ResourceType> | null = null,
): Promise<number> {
  const now = nowIso();
  const statements: D1PreparedStatement[] = [];
  const notRefreshed = (error: string) => JSON.stringify({ sourceLabel: scan.label, error, at: now });
  let found = 0;

  if (scan.status === "missing_secret" || scan.resources.length === 0) {
    // Nothing could be read: everything this source found before keeps its data and shows Not refreshed.
    statements.push(
      only
        ? db
            .prepare(
              "UPDATE credentials SET not_refreshed = ? WHERE source_id = ? AND removed_at IS NULL AND not_refreshed IS NULL AND type IN (SELECT value FROM json_each(?))",
            )
            .bind(
              notRefreshed(scan.error?.message ?? "The source couldn't be scanned"),
              scan.source.id,
              JSON.stringify([...only].map((r) => CREDENTIAL_TYPE[r])),
            )
        : db
            .prepare("UPDATE credentials SET not_refreshed = ? WHERE source_id = ? AND removed_at IS NULL AND not_refreshed IS NULL")
            .bind(notRefreshed(scan.error?.message ?? "The source couldn't be scanned"), scan.source.id),
    );
  }

  for (const result of scan.resources) {
    const type = CREDENTIAL_TYPE[result.type];
    if (!result.ok) {
      statements.push(
        db
          .prepare("UPDATE credentials SET not_refreshed = ? WHERE type = ? AND scope_id = ? AND removed_at IS NULL")
          .bind(notRefreshed(result.error ?? "Scan failed"), type, result.scopeId),
      );
      continue;
    }
    const seen: string[] = [];
    for (const credential of result.credentials) {
      const { id, statement } = await upsert(db, scan.source.id, credential, now);
      seen.push(id);
      statements.push(statement);
    }
    found += seen.length;

    if (result.zonesOk !== undefined) {
      // Zone-level resources: removal only for zones that were read.
      const failedZones = (result.zonesFailed ?? []).map((z) => z.id);
      // Removal only for zones that were read; zones that no longer exist count as read.
      statements.push(
        db
          .prepare(
            `UPDATE credentials SET removed_at = ? WHERE type = ? AND scope_id = ? AND removed_at IS NULL
             AND id NOT IN (SELECT value FROM json_each(?)) AND COALESCE(zone_id, '') NOT IN (SELECT value FROM json_each(?))`,
          )
          .bind(now, type, result.scopeId, JSON.stringify(seen), JSON.stringify(failedZones)),
      );
      for (const zone of result.zonesFailed ?? []) {
        statements.push(
          db
            .prepare("UPDATE credentials SET not_refreshed = ? WHERE type = ? AND scope_id = ? AND zone_id = ? AND removed_at IS NULL")
            .bind(notRefreshed(zone.error), type, result.scopeId, zone.id),
        );
      }
    } else {
      statements.push(
        db
          .prepare("UPDATE credentials SET removed_at = ? WHERE type = ? AND scope_id = ? AND removed_at IS NULL AND id NOT IN (SELECT value FROM json_each(?))")
          .bind(now, type, result.scopeId, JSON.stringify(seen)),
      );
    }
  }

  scan.errors.forEach((e, i) => {
    statements.push(
      db
        .prepare(
          "INSERT INTO scan_errors (run_id, seq, source_id, source_label, scope, resource, http_status, message, hint, secret_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(runId, startSeq + i, e.sourceId, e.sourceLabel, e.scope, e.resource, e.httpStatus, e.message.slice(0, 500), e.hint, e.secretName),
    );
  });

  const previous = await db
    .prepare("SELECT status, consecutive_failures, first_failed_run, last_scanned_at, state FROM source_state WHERE source_id = ?")
    .bind(scan.source.id)
    .first<{ status: string; consecutive_failures: number; first_failed_run: string | null; last_scanned_at: string | null; state: string }>();
  const prevState = parseJson<Partial<SourceStateJson>>(previous?.state, {});
  const scanned = scan.status !== "missing_secret";
  const fresh: CoverageResource[] = scan.resources.map((r) => ({
    type: r.type,
    ok: r.ok,
    count: r.ok ? r.count : null,
    ...(r.zonesTotal !== undefined ? { zonesOk: r.zonesOk?.length ?? 0, zonesTotal: r.zonesTotal } : {}),
    error: r.error,
    ...(r.optional ? { optional: true, httpStatus: r.httpStatus } : {}),
  }));
  let coverage: SourceStateJson["coverage"];
  let status: string = scan.status;
  if (!scanned) coverage = prevState.coverage ?? [];
  else if (!only) coverage = fresh.length ? [{ accountId: scan.scope.id, accountName: scan.scope.label, resources: fresh }] : [];
  else if (fresh.length === 0) coverage = prevState.coverage ?? [];
  else {
    // Scoped scan: replace the scanned types and keep the rest, then work out the status from all of them.
    const before = (prevState.coverage ?? []).find((c) => c.accountId === scan.scope.id) ?? prevState.coverage?.[0];
    const resources = [...(before?.resources ?? []).filter((r) => !only.has(r.type as ResourceType)), ...fresh].sort(
      (a, b) => RESOURCE_ORDER.indexOf(a.type) - RESOURCE_ORDER.indexOf(b.type),
    );
    coverage = [{ accountId: scan.scope.id, accountName: scan.scope.label, resources }];
    status = statusFromCoverage(resources);
  }
  const ok = status === "ok";
  // Like members, only full scans read managed OAuth settings; a scan that didn't read them keeps the stored list.
  const oauthApps =
    scan.source.kind !== "account" ? undefined : scanned && !only && scan.oauthApps !== undefined ? scan.oauthApps : prevState.oauthApps;
  const state: SourceStateJson = {
    label: scan.label,
    kind: scan.source.kind,
    secretName: scan.source.secret,
    userEmail: scan.userEmail ?? prevState.userEmail ?? null,
    token: scan.token ?? (scanned ? null : (prevState.token ?? null)),
    coverage,
    lastError: only ? (scan.error ?? (ok ? null : (prevState.lastError ?? null))) : scan.error,
    members: scan.source.kind === "account" ? (scanned && !only ? scan.members : (prevState.members ?? null)) : null,
    ...(oauthApps !== undefined ? { oauthApps } : {}),
  };
  statements.push(
    db
      .prepare(
        `INSERT INTO source_state (source_id, status, consecutive_failures, first_failed_run, last_scanned_at, last_run_id, state)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source_id) DO UPDATE SET status = excluded.status, consecutive_failures = excluded.consecutive_failures,
           first_failed_run = excluded.first_failed_run, last_scanned_at = excluded.last_scanned_at,
           last_run_id = excluded.last_run_id, state = excluded.state`,
      )
      .bind(
        scan.source.id,
        status,
        // The failure streak (source failure alerts) and "Last scanned" only move on full scans.
        only ? (previous?.consecutive_failures ?? 0) : ok ? 0 : (previous?.consecutive_failures ?? 0) + 1,
        only ? (previous?.first_failed_run ?? null) : ok ? null : previous && previous.consecutive_failures > 0 ? previous.first_failed_run : runId,
        only ? (previous?.last_scanned_at ?? null) : scanned ? now : (previous?.last_scanned_at ?? null),
        runId,
        JSON.stringify(state),
      ),
  );

  await batch(db, statements);
  return found;
}

/**
 * Decision 56: a removed dashboard source. Its credentials are retired like decision 55's and its state is deleted.
 * Used by DELETE /api/sources/:id and again after a scan, in case the source was removed while the scan ran.
 */
export const retireSourceStatements = (db: D1Database, sourceId: string) =>
  [
    db
      .prepare("UPDATE credentials SET removed_at = ?, removed_reason = 'source_removed' WHERE source_id = ? AND removed_at IS NULL")
      .bind(nowIso(), sourceId),
    db.prepare("DELETE FROM source_state WHERE source_id = ?").bind(sourceId),
  ] as const;

export interface RetiredSource {
  sourceId: string;
  credentials: number;
}

/**
 * Decision 55, full scans only: sources that are no longer configured (in SCAN_SOURCES or, decision 56, in
 * user_sources). Their credentials are marked removed
 * (reason `source_removed`), so they stop alerting and are deleted after 30 days like any other removed credential, and
 * their source state and usage sync rows go. If the source comes back, its next scan restores the credentials.
 */
export async function retireRemovedSources(db: D1Database, configured: SourceConfig[]): Promise<RetiredSource[]> {
  // A SCAN_SOURCES value that doesn't parse reads as empty; that must never retire everything, even when dashboard
  // sources (decision 56) exist.
  if (!configured.some((s) => s.origin === "config")) return [];
  const ids = JSON.stringify(configured.map((s) => s.id));
  const accountIds = JSON.stringify(configured.flatMap((s) => (s.kind === "account" && s.accountId ? [s.accountId] : [])));
  const gone = (
    await db
      .prepare(
        `SELECT source_id, SUM(n) AS credentials FROM (
           SELECT source_id, COUNT(*) AS n FROM credentials WHERE removed_at IS NULL GROUP BY source_id
           UNION ALL SELECT source_id, 0 FROM source_state
         ) WHERE source_id NOT IN (SELECT value FROM json_each(?)) GROUP BY source_id ORDER BY source_id`,
      )
      .bind(ids)
      .all<{ source_id: string; credentials: number }>()
  ).results;
  if (gone.length === 0) return [];
  await db.batch([
    db
      .prepare(
        `UPDATE credentials SET removed_at = ?, removed_reason = 'source_removed'
         WHERE removed_at IS NULL AND source_id NOT IN (SELECT value FROM json_each(?))`,
      )
      .bind(nowIso(), ids),
    db.prepare("DELETE FROM source_state WHERE source_id NOT IN (SELECT value FROM json_each(?))").bind(ids),
    db.prepare("DELETE FROM usage_sync WHERE account_id NOT IN (SELECT value FROM json_each(?))").bind(accountIds),
    db.prepare("DELETE FROM token_actors WHERE account_id NOT IN (SELECT value FROM json_each(?))").bind(accountIds),
  ]);
  return gone.map((g) => ({ sourceId: g.source_id, credentials: Number(g.credentials) }));
}
