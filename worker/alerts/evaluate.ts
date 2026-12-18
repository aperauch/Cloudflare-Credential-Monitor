// Creates alert rows at scan time (spec 4.2 "Alert rules"). Rows are written before anything is sent, and the
// unique dedupe key makes sure each (subject, threshold, expiresAt) alerts once.
import { daysLeft, deriveStatus, effectiveThresholds, isCovered, type Thresholds } from "../../shared/credentials.ts";
import { auditStatement, batch, logAudit, nowIso, parseJson, randomId, type AuditEntry } from "../lib.ts";
import type { Logger } from "../log.ts";
import type { SourceStateJson } from "../scan/store.ts";
import { CREDENTIAL_SELECT, details, mutedNow, statusInput, toCredentialRow, type AlertSubjectJson, type CredentialDbRow } from "../views.ts";

const utcDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

interface ExistingAlert {
  id: string;
  credential_id: string;
  kind: string;
  threshold_days: number | null;
  expires_at: string | null;
  deliveries: number;
  sent: number;
}

export interface EvaluateResult {
  created: number;
  unmuted: number;
}

function attentionReason(row: CredentialDbRow): string {
  const d = details(row);
  if (d.serviceToken?.leak) return `Leak reported by ${d.serviceToken.leak.reporter} on ${utcDate.format(new Date(d.serviceToken.leak.reportedAt))} UTC`;
  const pack = (d.certificate?.packStatus ?? "unknown").replace(/_/g, " ");
  // A pack with no certificate yet was never issued, so nothing is being renewed (decision 64).
  return row.expires_at ? `Certificate renewal failing: ${pack}` : `Certificate never issued: ${pack}`;
}

export async function evaluateAlerts(
  db: D1Database,
  runId: string,
  thresholds: Thresholds,
  sourceFailureAlerts: boolean,
  log: Logger,
  now = Date.now(),
): Promise<EvaluateResult> {
  const nowText = nowIso(now);
  const statements: D1PreparedStatement[] = [];
  let created = 0;

  // Muting ends when the time is up or the credential's expiry changes (renewed, or gained an expiry).
  const mutes = await db
    .prepare("SELECT m.credential_id, m.until, m.expires_at_snapshot, c.expires_at FROM mutes m JOIN credentials c ON c.id = m.credential_id")
    .all<{ credential_id: string; until: string | null; expires_at_snapshot: string | null; expires_at: string | null }>();
  const unmutes: AuditEntry[] = [];
  for (const m of mutes.results) {
    const timeUp = m.until !== null && Date.parse(m.until) <= now;
    const renewed = (m.expires_at_snapshot ?? "") !== (m.expires_at ?? "");
    if (timeUp || renewed) {
      const entry = { actor: "system", action: "credential.unmute.auto", target: m.credential_id, detail: { reason: timeUp ? "until" : "renewed" } };
      unmutes.push(entry);
      statements.push(db.prepare("DELETE FROM mutes WHERE credential_id = ?").bind(m.credential_id), auditStatement(db, entry, nowText));
    }
  }
  await batch(db, statements.splice(0));
  for (const entry of unmutes) logAudit(log, entry);
  const unmuted = unmutes.length;

  const rows = (await db.prepare(`${CREDENTIAL_SELECT} WHERE c.removed_at IS NULL`).all<CredentialDbRow>()).results;
  const existing = (
    await db
      .prepare(
        `SELECT a.id, a.credential_id, a.kind, a.threshold_days, a.expires_at,
           (SELECT COUNT(*) FROM alert_deliveries d WHERE d.alert_id = a.id) AS deliveries,
           (SELECT COUNT(*) FROM alert_deliveries d WHERE d.alert_id = a.id AND d.status = 'sent') AS sent
         FROM alerts a WHERE a.credential_id IS NOT NULL AND a.skip_reason IS NULL AND a.kind IN ('threshold', 'expired')`,
      )
      .all<ExistingAlert>()
  ).results;
  const byCredential = new Map<string, ExistingAlert[]>();
  for (const a of existing) byCredential.set(a.credential_id, [...(byCredential.get(a.credential_id) ?? []), a]);
  const allKeys = new Set(
    (await db.prepare("SELECT dedupe_key FROM alerts WHERE credential_id IS NOT NULL").all<{ dedupe_key: string }>()).results.map((r) => r.dedupe_key),
  );

  const insert = (
    key: string,
    kind: string,
    row: CredentialDbRow,
    thresholdDays: number | null,
    reason: string | null,
    skip: { reason: "superseded"; by: number } | null,
  ) => {
    if (allKeys.has(key)) return;
    allKeys.add(key);
    const credential = toCredentialRow(row, thresholds, now, new Set());
    const subject: AlertSubjectJson = {
      kind: "credential",
      id: row.id,
      name: row.name ?? "Unnamed token",
      type: row.type,
      scopeLabel: row.scope_label,
      scope: { kind: row.scope_kind, id: row.scope_id, label: row.scope_label },
      cloudflareId: row.cloudflare_id,
      zoneName: row.zone_name,
      cloudflareUrl: credential.cloudflareUrl,
    };
    if (!skip) created++;
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO alerts (id, dedupe_key, created_at, kind, credential_id, threshold_days, expires_at, skip_reason, superseded_by, reason, subject, run_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(randomId("alr"), key, nowText, kind, row.id, thresholdDays, row.expires_at, skip?.reason ?? null, skip?.by ?? null, reason, JSON.stringify(subject), runId),
    );
  };

  for (const row of rows) {
    const input = statusInput(row);
    const { status } = deriveStatus(input, thresholds, now);
    const muted = mutedNow(row, now);
    const expKey = row.expires_at ?? "";
    const own = byCredential.get(row.id) ?? [];

    // Renewal resets the cycle: undelivered alerts for an old expiry are skipped.
    for (const a of own) {
      // Undelivered includes failed deliveries: after a renewal they stop retrying (spec 4.2).
      if ((a.expires_at ?? "") !== expKey && a.sent === 0) {
        statements.push(db.prepare("UPDATE alerts SET skip_reason = 'renewed' WHERE id = ?").bind(a.id));
      }
    }
    const current = own.filter((a) => (a.expires_at ?? "") === expKey);

    // Needs attention: one alert per episode. A leak alerts even when muted (spec 4.2).
    let episode = row.attention_since;
    if (status === "attention") {
      if (!episode) {
        episode = nowText;
        statements.push(db.prepare("UPDATE credentials SET attention_since = ? WHERE id = ?").bind(episode, row.id));
      }
      const leak = Boolean(input.leakReportedAt);
      if (leak || !muted) insert(`crd:${row.id}|attention|${episode}`, "attention", row, null, attentionReason(row), null);
    } else if (episode) {
      statements.push(db.prepare("UPDATE credentials SET attention_since = NULL WHERE id = ?").bind(row.id));
    }

    // Muted and turned-off credentials don't get threshold or expiry alerts (spec 4.2). A leaked service token is
    // usually turned off too, so it only gets the attention alert above.
    const disabled =
      status === "disabled" ||
      input.enabled === false ||
      input.tokenStatus === "disabled" ||
      input.packStatus === "inactive" ||
      input.packStatus === "deactivating";
    // A timed-out pack whose hostnames another valid certificate covers doesn't need alerts (decision 64).
    if (muted || disabled || !row.expires_at || isCovered(input, now)) continue;

    const expired = Date.parse(row.expires_at) <= now || status === "expired";
    if (expired) {
      insert(`crd:${row.id}|0|${expKey}`, "expired", row, 0, null, null);
      for (const a of current) {
        if (a.kind === "threshold" && a.deliveries === 0) {
          statements.push(db.prepare("UPDATE alerts SET skip_reason = 'superseded', superseded_by = 0 WHERE id = ?").bind(a.id));
        }
      }
      continue;
    }

    const left = daysLeft(row.expires_at, now);
    if (left === null) continue;
    const effective = effectiveThresholds(row.type, thresholds, input.validityDays);
    const due = effective.filter((t) => left <= t);
    if (due.length === 0) continue;
    const smallest = Math.min(...due, ...current.filter((a) => a.kind === "threshold").map((a) => a.threshold_days ?? Infinity));
    for (const t of due) {
      insert(`crd:${row.id}|${t}|${expKey}`, "threshold", row, t, null, t === smallest ? null : { reason: "superseded", by: smallest });
    }
    for (const a of current) {
      if (a.kind === "threshold" && a.deliveries === 0 && (a.threshold_days ?? 0) > smallest) {
        statements.push(db.prepare("UPDATE alerts SET skip_reason = 'superseded', superseded_by = ? WHERE id = ?").bind(smallest, a.id));
      }
    }
  }

  // Source failing: when a source has failed 2 scans in a row, once per failure streak.
  if (sourceFailureAlerts) {
    const states = await db
      .prepare("SELECT source_id, consecutive_failures, first_failed_run, state FROM source_state WHERE consecutive_failures >= 2 AND first_failed_run IS NOT NULL")
      .all<{ source_id: string; consecutive_failures: number; first_failed_run: string; state: string }>();
    for (const s of states.results) {
      const state = parseJson<Partial<SourceStateJson>>(s.state, {});
      const failed = state.coverage?.flatMap((c) => c.resources).find((r) => !r.ok);
      const subject: AlertSubjectJson & { resource: string | null; failures: number } = {
        kind: "source",
        id: s.source_id,
        label: state.label ?? s.source_id,
        sourceKind: state.kind ?? "account",
        ...(state.secretName ? { secretName: state.secretName } : {}),
        resource: failed ? RESOURCE_NAMES[failed.type] ?? failed.type : null,
        failures: s.consecutive_failures,
      };
      const key = `src:${s.source_id}|${s.first_failed_run}`;
      const res = await db
        .prepare(
          `INSERT OR IGNORE INTO alerts (id, dedupe_key, created_at, kind, source_id, reason, subject, run_id)
           VALUES (?, ?, ?, 'source_failing', ?, ?, ?, ?)`,
        )
        .bind(randomId("alr"), key, nowText, s.source_id, state.lastError?.message ?? "Scan failed", JSON.stringify(subject), runId)
        .run();
      created += res.meta.changes ?? 0;
    }
  }

  await batch(db, statements);
  return { created, unmuted };
}

const RESOURCE_NAMES: Record<string, string> = {
  account_tokens: "Account API tokens",
  service_tokens: "Access service tokens",
  certificates: "Advanced certificates",
  user_tokens: "User API tokens",
};
