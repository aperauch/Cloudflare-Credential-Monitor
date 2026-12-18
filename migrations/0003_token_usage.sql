-- API token usage from Audit Logs v2 (decision 37). Synced in whole hours, so a retried sync replaces rows
-- instead of counting twice. Kept for 8 days; the dashboard shows 7.

-- Requests per token, hour, source IP, and client (parsed user agent).
CREATE TABLE token_usage_hourly (
  token_id TEXT NOT NULL,             -- Cloudflare token ID (account or user token)
  account_id TEXT NOT NULL,
  hour TEXT NOT NULL,                 -- ISO hour start, e.g. 2026-12-11T01:00:00.000Z
  ip TEXT NOT NULL,
  client TEXT NOT NULL,               -- '' when the request had no user agent
  requests INTEGER NOT NULL,
  errors INTEGER NOT NULL,            -- status >= 400 or a failed result
  last_at TEXT NOT NULL,
  PRIMARY KEY (token_id, account_id, hour, ip, client)
);
CREATE INDEX token_usage_hourly_hour ON token_usage_hourly (hour);

-- The most recent requests per token (up to 25), for the detail page.
CREATE TABLE token_usage_events (
  id TEXT PRIMARY KEY,                -- audit log event ID
  token_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  at TEXT NOT NULL,
  ip TEXT,
  method TEXT,
  path TEXT,
  status INTEGER,
  ray_id TEXT,
  user_agent TEXT,
  action TEXT,
  result TEXT
);
CREATE INDEX token_usage_events_token ON token_usage_events (token_id, at);

-- Sync position per account: everything before synced_through has been read.
CREATE TABLE usage_sync (
  account_id TEXT PRIMARY KEY,
  synced_through TEXT,
  ok INTEGER NOT NULL,
  error TEXT,
  http_status INTEGER,
  partial INTEGER NOT NULL DEFAULT 0, -- 1 when the last sync stopped at its page budget and will catch up
  updated_at TEXT NOT NULL
);
