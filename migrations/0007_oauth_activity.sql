-- OAuth sign-ins to the Cloudflare API (decision 63): requests made with OAuth tokens, such as the cf CLI, Wrangler, and
-- MCP servers, from Audit Logs v2 (actor.context = "oauth"). Read by the same sync as token usage, in whole hours, and
-- kept for 8 days; the dashboard shows 7.

-- Requests per person, hour, source IP, and client (parsed user agent).
CREATE TABLE oauth_activity_hourly (
  account_id TEXT NOT NULL,
  user_id TEXT NOT NULL,              -- Cloudflare user ID (actor.id)
  hour TEXT NOT NULL,                 -- ISO hour start
  ip TEXT NOT NULL,
  client TEXT NOT NULL,               -- '' when the request had no user agent
  requests INTEGER NOT NULL,
  changes INTEGER NOT NULL,           -- action type create, update, or delete
  errors INTEGER NOT NULL,            -- status >= 400 or a failed result
  last_at TEXT NOT NULL,
  PRIMARY KEY (account_id, user_id, hour, ip, client)
);
CREATE INDEX oauth_activity_hourly_hour ON oauth_activity_hourly (hour);

-- Each person's email, which not every audit event includes.
CREATE TABLE oauth_users (
  account_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, user_id)
);

-- The most recent changes per person and account (up to 25), for the OAuth page.
CREATE TABLE oauth_events (
  id TEXT PRIMARY KEY,                -- audit log event ID
  account_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  at TEXT NOT NULL,
  ip TEXT,
  method TEXT,
  path TEXT,
  status INTEGER,
  user_agent TEXT,
  action TEXT,                        -- the audit log's description, such as "Create D1 Database"
  action_type TEXT,                   -- create, update, or delete
  result TEXT
);
CREATE INDEX oauth_events_user ON oauth_events (account_id, user_id, at);

-- The first sync after this migration rereads the 7-day window once, so OAuth activity is complete at once.
ALTER TABLE usage_sync ADD COLUMN oauth_backfilled INTEGER NOT NULL DEFAULT 0;
