-- Schema for docs/ux/ux-spec.md sections 4 and 13.1. Times are ISO 8601 strings in UTC.

-- One row per credential the scanner has seen. The ID is derived from (type, scope, Cloudflare ID).
CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,                 -- account_token | user_token | service_token | certificate
  cloudflare_id TEXT NOT NULL,
  scope_kind TEXT NOT NULL,           -- account | user
  scope_id TEXT NOT NULL,             -- account ID, or the user's ID
  scope_label TEXT,
  account_id TEXT,                    -- for deep links; null for user tokens
  zone_id TEXT,
  zone_name TEXT,
  source_id TEXT NOT NULL,
  name TEXT,
  identifier TEXT,
  expires_at TEXT,
  last_used_at TEXT,
  created_at TEXT,
  cloudflare_state TEXT,
  owner TEXT,
  details TEXT NOT NULL DEFAULT '{}', -- JSON: token | serviceToken | certificate fields (spec 4.1)
  search_text TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  removed_at TEXT,
  not_refreshed TEXT,                 -- JSON {sourceLabel, error, at} while its scope's latest result failed
  attention_since TEXT,               -- start of the current Needs attention episode
  UNIQUE (type, scope_id, cloudflare_id)
);
CREATE INDEX credentials_scope ON credentials (scope_id, type, zone_id);
CREATE INDEX credentials_removed ON credentials (removed_at);

CREATE TABLE mutes (
  credential_id TEXT PRIMARY KEY,
  muted_by TEXT NOT NULL,
  muted_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  until TEXT,
  expires_at_snapshot TEXT            -- muting ends when the credential's expiry changes
);

CREATE TABLE scan_runs (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL,              -- cron | manual
  triggered_by TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  heartbeat_at TEXT NOT NULL,
  status TEXT NOT NULL,               -- running | succeeded | partial | failed (interrupted is worked out)
  credentials_found INTEGER,
  alerts_sent INTEGER,
  error_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX scan_runs_started ON scan_runs (started_at);

CREATE TABLE scan_errors (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  source_id TEXT NOT NULL,
  source_label TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  http_status INTEGER,
  message TEXT NOT NULL,
  hint TEXT NOT NULL,
  secret_name TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

-- Latest result per source: status, failure streak, coverage, token, members (spec 4.2, 5.4).
CREATE TABLE source_state (
  source_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,               -- ok | partial | failing | missing_secret
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  first_failed_run TEXT,
  last_scanned_at TEXT,
  last_run_id TEXT,
  state TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,    -- (subject, threshold key, expiresAt): written before anything is sent
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- threshold | expired | attention | source_failing
  credential_id TEXT,
  source_id TEXT,
  threshold_days INTEGER,
  expires_at TEXT,
  skip_reason TEXT,                   -- superseded | renewed
  superseded_by INTEGER,
  reason TEXT,                        -- attention or source error text for the digest
  subject TEXT NOT NULL,              -- JSON snapshot taken when the alert was created
  final_error TEXT,                   -- "No channel was on"
  run_id TEXT
);
CREATE INDEX alerts_created ON alerts (created_at);
CREATE INDEX alerts_credential ON alerts (credential_id, created_at);

CREATE TABLE alert_deliveries (
  alert_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  status TEXT NOT NULL,               -- pending | sent | failed
  error TEXT,
  attempted_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  gave_up INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (alert_id, channel_id)
);
CREATE INDEX alert_deliveries_channel ON alert_deliveries (channel_id, status);

CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,                 -- email | webhook
  enabled INTEGER NOT NULL,
  recipients TEXT,                    -- JSON string[]
  webhook_url TEXT,                   -- AES-GCM encrypted
  webhook_url_display TEXT,
  auth_header_name TEXT,
  auth_header_value TEXT,             -- AES-GCM encrypted
  signing_secret TEXT,                -- AES-GCM encrypted
  last_delivery TEXT,                 -- JSON {status, at, error, test}
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE INDEX audit_log_at ON audit_log (at);
