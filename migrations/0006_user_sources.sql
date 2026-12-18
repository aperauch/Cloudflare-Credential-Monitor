-- Decision 56: user API tokens that people add on the Sources page, so a new user token needs no Worker secret
-- and no deploy. One row per Cloudflare user; adding another token for the same user replaces it.
CREATE TABLE user_sources (
  id TEXT PRIMARY KEY,                -- usr_<stable ID from the Cloudflare user ID>; the upsert conflicts on this
  cloudflare_user_id TEXT NOT NULL UNIQUE, -- implied by id, kept as a guard
  email TEXT NOT NULL,                -- the token owner's Cloudflare email, lowercased
  token_id TEXT NOT NULL,             -- Cloudflare token ID (an identifier, not a secret)
  token_value TEXT NOT NULL,          -- AES-GCM encrypted with CHANNEL_SECRET_KEY, never returned by the API
  added_by TEXT NOT NULL,             -- Access email of the person who first added it
  added_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Decision 57: who each API token seen in the audit logs belongs to, for the list of tokens no source monitors.
-- Filled by the usage sync from Audit Logs v2 (actor.type, actor.email, actor.token.name). Kept for 8 days.
CREATE TABLE token_actors (
  token_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  actor_type TEXT,                    -- user | account (as Audit Logs v2 reports it)
  actor_email TEXT,                   -- the owner's email for user tokens
  token_name TEXT,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (token_id, account_id)
);
CREATE INDEX token_actors_seen ON token_actors (last_seen_at);
CREATE INDEX token_actors_account ON token_actors (account_id);

-- The unknown tokens list looks credentials up by Cloudflare ID.
CREATE INDEX credentials_cloudflare_id ON credentials (cloudflare_id);

-- 1 once an account's first sync after this migration has reread the 7-day window to fill token_actors.
ALTER TABLE usage_sync ADD COLUMN actors_backfilled INTEGER NOT NULL DEFAULT 0;
