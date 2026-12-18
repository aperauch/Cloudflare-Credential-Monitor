-- Admins added on the Admins page (decision 35). ADMIN_EMAILS stays the permanent list, so the dashboard can't
-- lock everyone out.
CREATE TABLE admins (
  email TEXT PRIMARY KEY,             -- lowercased
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL
);

-- People who signed in through Access, so admins can pick from them.
CREATE TABLE users (
  email TEXT PRIMARY KEY,             -- lowercased
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
