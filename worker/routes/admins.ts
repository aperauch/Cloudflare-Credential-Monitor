// Admin management (decision 35). ADMIN_EMAILS admins are permanent; others are added and removed here.
import { Hono } from "hono";
import type { AdminEntry, AdminsResponse, PersonEntry } from "../../shared/api.ts";
import { readJson, type AppEnv } from "../http.ts";
import { HttpError, adminEmails, audit, nowIso, validation } from "../lib.ts";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PEOPLE_SHOWN = 200;

/** Remembers who signed in, so admins can pick from them. Called once per dashboard load (GET /api/me). */
export async function recordSignIn(db: D1Database, email: string): Promise<void> {
  const now = nowIso();
  await db
    .prepare("INSERT INTO users (email, first_seen_at, last_seen_at) VALUES (?, ?, ?) ON CONFLICT (email) DO UPDATE SET last_seen_at = excluded.last_seen_at")
    .bind(email.toLowerCase(), now, now)
    .run();
}

async function adminsResponse(db: D1Database, env: Env): Promise<AdminsResponse> {
  const config = adminEmails(env);
  const added = (await db.prepare("SELECT email, added_by, added_at FROM admins ORDER BY email").all<{ email: string; added_by: string; added_at: string }>()).results;
  const users = (
    await db.prepare("SELECT email, last_seen_at FROM users ORDER BY last_seen_at DESC LIMIT ?").bind(PEOPLE_SHOWN).all<{ email: string; last_seen_at: string }>()
  ).results;
  const lastSeen = new Map(users.map((u) => [u.email, u.last_seen_at]));
  const dashboardAdmins = new Set(added.map((a) => a.email));

  const admins: AdminEntry[] = [
    ...[...config].sort().map((email) => ({ email, source: "config" as const, addedBy: null, addedAt: null, lastSeenAt: lastSeen.get(email) ?? null })),
    ...added
      .filter((a) => !config.has(a.email))
      .map((a) => ({ email: a.email, source: "dashboard" as const, addedBy: a.added_by, addedAt: a.added_at, lastSeenAt: lastSeen.get(a.email) ?? null })),
  ];
  const people: PersonEntry[] = users.map((u) => ({
    email: u.email,
    role: config.has(u.email) || dashboardAdmins.has(u.email) ? "admin" : "viewer",
    lastSeenAt: u.last_seen_at,
  }));
  return { admins, people };
}

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.get("/", async (c) => c.json(await adminsResponse(c.env.DB, c.env)));

adminRoutes.post("/", async (c) => {
  const me = c.get("me");
  const raw = (await readJson(c))["email"];
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) throw validation({ email: "Enter a valid email address." });
  if (!adminEmails(c.env).has(email)) {
    const result = await c.env.DB.prepare("INSERT OR IGNORE INTO admins (email, added_by, added_at) VALUES (?, ?, ?)").bind(email, me.email, nowIso()).run();
    if (result.meta.changes) await audit(c.env.DB, c.get("log"), { actor: me.email, action: "admin.add", target: email });
  }
  return c.json(await adminsResponse(c.env.DB, c.env));
});

adminRoutes.delete("/:email", async (c) => {
  const me = c.get("me");
  // Hono has already decoded the path parameter; decoding again would break (or throw on) an address with a `%`.
  const email = c.req.param("email").toLowerCase();
  if (adminEmails(c.env).has(email)) {
    throw new HttpError(409, "config_admin", `${email} is listed as an admin in deployment.json, so it can only be removed there.`);
  }
  if (email === me.email.toLowerCase()) throw new HttpError(409, "self", "You can't remove your own admin access. Ask another admin.");
  const result = await c.env.DB.prepare("DELETE FROM admins WHERE email = ?").bind(email).run();
  if (result.meta.changes) await audit(c.env.DB, c.get("log"), { actor: me.email, action: "admin.remove", target: email });
  return c.json(await adminsResponse(c.env.DB, c.env));
});
