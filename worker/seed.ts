import { nowIso, randomId } from "./lib.ts";

/**
 * One-time defaults: the email channel for DEFAULT_ALERT_RECIPIENT (decision 26). Runs before the first scan
 * and the first channel list, and never again, so deleting the channel sticks.
 */
export async function seedDefaults(db: D1Database, env: Env): Promise<void> {
  const claimed = await db
    .prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded', ?)")
    .bind(JSON.stringify(nowIso()))
    .run();
  if (!claimed.meta.changes) return;
  const recipient = env.DEFAULT_ALERT_RECIPIENT;
  if (!recipient) return;
  const now = nowIso();
  await db
    .prepare(
      "INSERT INTO channels (id, name, type, enabled, recipients, created_at, updated_by, updated_at) VALUES (?, 'Alert email', 'email', 1, ?, ?, 'system', ?)",
    )
    .bind(randomId("chn", 10), JSON.stringify([recipient]), now, now)
    .run();
}
