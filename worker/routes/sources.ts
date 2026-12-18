// Sources: scanning tokens, their coverage, user token coverage, unknown tokens, and recent runs (spec 5.4). Managed
// OAuth moved to the OAuth page (decision 63). Anyone can
// add or remove their own user API token here (decision 56); the handlers check that the token is theirs.
import { Hono } from "hono";
import type { AddUserTokenResponse, Source, SourcesResponse } from "../../shared/api.ts";
import { SCAN_CRON } from "../../shared/credentials.ts";
import { assertSecretKey, encryptSecret } from "../crypto.ts";
import { logDenial, readJson, type AppEnv } from "../http.ts";
import {
  HttpError,
  audit,
  auditStatement,
  batchResults,
  logAudit,
  nextScheduledAt,
  nowIso,
  secretValue,
  sourcesFromEnv,
  stableId,
  validation,
} from "../lib.ts";
import { toRunSummary, type RunDbRow } from "../runs.ts";
import { missingSecretHint } from "../scan/cloudflare.ts";
import { retireSourceStatements } from "../scan/store.ts";
import { MAX_DASHBOARD_SOURCES, allSources, userTokenContext } from "../sources.ts";
import { sourceStates } from "../state.ts";
import { unknownTokens } from "../usage-views.ts";
import { inspectUserToken, tokenFormatProblem } from "../user-tokens.ts";

const UNCOVERED_SHOWN = 500;

interface UsageSyncDbRow {
  account_id: string;
  synced_through: string | null;
  ok: number;
  error: string | null;
  partial: number;
}

export const sourceRoutes = new Hono<AppEnv>();

sourceRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const configured = await allSources(c.env);
  const states = await sourceStates(db);
  const tokenIds = [...states.values()].map((s) => s.parsed.token?.id).filter(Boolean);
  const tokenCredentials = new Map(
    (
      await db
        .prepare("SELECT id, cloudflare_id FROM credentials WHERE type IN ('account_token', 'user_token') AND cloudflare_id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(tokenIds))
        .all<{ id: string; cloudflare_id: string }>()
    ).results.map((r) => [r.cloudflare_id, r.id]),
  );

  const usageRows = new Map(
    (await db.prepare("SELECT account_id, synced_through, ok, error, partial FROM usage_sync").all<UsageSyncDbRow>()).results.map((r) => [r.account_id, r]),
  );

  const sources: Source[] = configured.map((s) => {
    const state = states.get(s.id);
    const p = state?.parsed ?? {};
    // Dashboard sources always have a stored token; a failed decrypt shows as a scan failure instead.
    const hasSecret = s.origin === "dashboard" || Boolean(secretValue(c.env, s.secret));
    const status: Source["status"] = !hasSecret
      ? "missing_secret"
      : !state || state.status === "missing_secret"
        ? "never_scanned"
        : (state.status as Source["status"]);
    return {
      id: s.id,
      label: s.label ?? p.label ?? s.secret,
      kind: s.kind,
      origin: s.origin,
      secretName: s.origin === "config" ? s.secret : null,
      added: s.added ?? null,
      status,
      consecutiveFailures: state?.consecutive_failures ?? 0,
      lastScannedAt: state?.last_scanned_at ?? null,
      lastError:
        status === "missing_secret"
          ? {
              message: `The Worker secret ${s.secret} isn't set.`,
              httpStatus: null,
              hint: missingSecretHint(s.secret),
            }
          : status === "ok" || status === "never_scanned"
            ? null
            : (p.lastError ?? null),
      token: p.token ? { ...p.token, credentialId: tokenCredentials.get(p.token.id) ?? null } : null,
      coverage: (p.coverage ?? []) as Source["coverage"],
      // A dashboard source knows its owner before its first scan.
      userEmail: p.userEmail ?? s.ownerEmail ?? null,
      usage: (() => {
        const u = s.kind === "account" && s.accountId ? usageRows.get(s.accountId) : undefined;
        return u ? { ok: Boolean(u.ok), error: u.error, syncedThrough: u.synced_through, partial: Boolean(u.partial) } : null;
      })(),
    };
  });

  // User token coverage: members of every readable account, merged by email (spec 4.2).
  const members = new Set<string>();
  const unreadable: string[] = [];
  let readable = 0;
  for (const s of configured.filter((x) => x.kind === "account")) {
    const state = states.get(s.id);
    if (!state?.last_scanned_at) continue;
    if (state.parsed.members) {
      readable++;
      for (const m of state.parsed.members) members.add(m.toLowerCase());
    } else {
      unreadable.push(s.label ?? state.parsed.label ?? s.secret);
    }
  }
  const userEmails = sources.flatMap((s) => (s.kind === "user" && s.userEmail ? [s.userEmail.toLowerCase()] : []));
  const covered = readable ? userEmails.filter((e) => members.has(e)) : userEmails;
  const uncovered = [...members].filter((m) => !covered.includes(m)).sort();
  const runs = (await db.prepare("SELECT * FROM scan_runs ORDER BY started_at DESC LIMIT 20").all<RunDbRow>()).results;

  const accountNames = new Map<string, string>();
  for (const state of states.values()) for (const cov of state.parsed.coverage ?? []) if (state.parsed.kind === "account") accountNames.set(cov.accountId, cov.accountName);

  const response: SourcesResponse = {
    sources,
    schedule: { cron: SCAN_CRON, nextAt: nextScheduledAt() },
    userCoverage: {
      available: readable > 0,
      totalMembers: members.size,
      covered: [...new Set(covered)].sort(),
      uncovered: uncovered.slice(0, UNCOVERED_SHOWN),
      uncoveredTruncated: uncovered.length > UNCOVERED_SHOWN,
      unreadableAccounts: readable > 0 ? unreadable : [],
    },
    unknownTokens: await unknownTokens(db, {
      scannerTokens: new Set(tokenIds.filter((id): id is string => Boolean(id))),
      coveredEmails: new Set(userEmails),
      accountNames,
    }),
    recentRuns: runs.map((r) => toRunSummary(r)),
  };
  return c.json(response);
});

/** Decision 56: add or replace a user API token. Viewers can only add a token they own. */
sourceRoutes.post("/user-tokens", async (c) => {
  const db = c.env.DB;
  const me = c.get("me");
  const log = c.get("log");
  // The AddUserTokenInput fields, checked here.
  const { token: rawToken, replaceId: rawReplaceId } = await readJson(c);
  const token = typeof rawToken === "string" ? rawToken.trim() : "";
  const replaceId = typeof rawReplaceId === "string" && rawReplaceId ? rawReplaceId : null;

  const problem = tokenFormatProblem(token);
  if (problem) throw validation({ token: problem }, problem);
  // Fail on a missing CHANNEL_SECRET_KEY before calling Cloudflare with the token.
  await assertSecretKey(c.env);
  let inspected;
  try {
    inspected = await inspectUserToken(token);
  } catch (error) {
    if (error instanceof HttpError) log.info("user_token_rejected", { code: error.code, status: error.status });
    throw error;
  }
  const email = inspected.email;

  if (me.role !== "admin" && email !== me.email.toLowerCase()) {
    const message = `This token belongs to ${email}, but you're signed in as ${me.email}. You can only add your own token; an admin can add one for someone else.`;
    logDenial(c, "tenant_mismatch", "not_owner", { resource: `user_token:${inspected.tokenId}` });
    throw validation({ token: message }, message);
  }

  const id = await stableId("usr", inspected.userId);
  if (replaceId && replaceId !== id) {
    const target = await db.prepare("SELECT email FROM user_sources WHERE id = ?").bind(replaceId).first<string>("email");
    const message = `This token belongs to ${email}, not ${target ?? "the person whose token you're replacing"}. Paste a token created by ${target ?? "them"}.`;
    throw validation({ token: message }, message);
  }

  // One source per person: a SCAN_SOURCES user source that already covers this email wins.
  const states = await sourceStates(db);
  const configuredDuplicate = sourcesFromEnv(c.env).find((s) => s.kind === "user" && states.get(s.id)?.parsed.userEmail?.toLowerCase() === email);
  if (configuredDuplicate) {
    const message = `${email}'s tokens are already monitored by the ${configuredDuplicate.secret} Worker secret.`;
    throw new HttpError(409, "already_covered", message, { token: message });
  }

  const existing = await db.prepare("SELECT id FROM user_sources WHERE id = ?").bind(id).first<string>("id");
  if (!existing) {
    const count = (await db.prepare("SELECT COUNT(*) AS n FROM user_sources").first<number>("n")) ?? 0;
    if (count >= MAX_DASHBOARD_SOURCES) {
      const message = `This monitor already has ${MAX_DASHBOARD_SOURCES} user tokens. Remove ones that aren't needed first.`;
      throw validation({ token: message }, message);
    }
  }

  const now = nowIso();
  const entry = { actor: me.email, action: existing ? "source.replace" : "source.add", target: id, detail: { email, tokenId: inspected.tokenId } };
  // The source and its audit row are written together.
  await batchResults(db, [
    db
      .prepare(
        `INSERT INTO user_sources (id, cloudflare_user_id, email, token_id, token_value, added_by, added_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET email = excluded.email, token_id = excluded.token_id, token_value = excluded.token_value,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .bind(id, inspected.userId, email, inspected.tokenId, await encryptSecret(c.env, token, userTokenContext(id)), me.email, now, me.email, now),
    auditStatement(db, entry, now),
  ] as const);
  logAudit(log, entry);
  log.info(existing ? "user_token_replaced" : "user_token_added", { source_id: id, token_id: inspected.tokenId });

  const response: AddUserTokenResponse = { sourceId: id, email, replaced: Boolean(existing), expiresAt: inspected.expiresAt };
  return c.json(response, existing ? 200 : 201);
});

/** Decision 56: stop monitoring a dashboard user token. Its credentials are retired at once (decision 55 rules). */
sourceRoutes.delete("/:id", async (c) => {
  const db = c.env.DB;
  const me = c.get("me");
  const id = c.req.param("id");
  if (sourcesFromEnv(c.env).some((s) => s.id === id)) {
    throw new HttpError(409, "config_source", "This source is set in deployment.json, so it can only be removed there.");
  }
  const isAdmin = me.role === "admin";
  // The owner is part of the lookup, so a viewer never loads someone else's source, and both "not
  // yours" and "doesn't exist" are 404.
  const row = await db
    .prepare("SELECT email FROM user_sources WHERE id = ? AND (? = 1 OR email = ?)")
    .bind(id, isAdmin ? 1 : 0, me.email.toLowerCase())
    .first<{ email: string }>();
  if (!row) {
    if (!isAdmin && (await db.prepare("SELECT 1 AS found FROM user_sources WHERE id = ?").bind(id).first<number>("found"))) {
      logDenial(c, "tenant_mismatch", "not_owner");
    }
    throw new HttpError(404, "not_found", "Source not found. You can only remove your own token; an admin can remove someone else's.");
  }
  const [retired] = await batchResults(db, [...retireSourceStatements(db, id), db.prepare("DELETE FROM user_sources WHERE id = ?").bind(id)] as const);
  const credentials = retired.meta.changes;
  await audit(db, c.get("log"), { actor: me.email, action: "source.remove", target: id, detail: { email: row.email, credentials } });
  c.get("log").info("user_token_removed", { source_id: id, owner: row.email, credentials });
  return c.body(null, 204);
});
