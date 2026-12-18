// Dashboard API (spec 13.2). Every route is behind Access; every write needs an admin except Scan now (decision 50) and
// adding or removing your own user token (decision 56).
import { Hono } from "hono";
import { adminWrites, authenticateRequest, noStore, sameOriginWrites, type AppEnv } from "./http.ts";
import { adminRoutes } from "./routes/admins.ts";
import { alertRoutes } from "./routes/alerts.ts";
import { channelRoutes } from "./routes/channels.ts";
import { credentialRoutes } from "./routes/credentials.ts";
import { oauthRoutes } from "./routes/oauth.ts";
import { scanRoutes } from "./routes/scans.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { sourceRoutes } from "./routes/sources.ts";
import { statusRoutes } from "./routes/status.ts";

export const api = new Hono<AppEnv>();

api.use("*", noStore, authenticateRequest, sameOriginWrites, adminWrites);

api.route("/", statusRoutes);
api.route("/credentials", credentialRoutes);
api.route("/scans", scanRoutes);
api.route("/sources", sourceRoutes);
api.route("/oauth", oauthRoutes);
api.route("/alerts", alertRoutes);
api.route("/settings", settingsRoutes);
api.route("/channels", channelRoutes);
api.route("/admins", adminRoutes);
