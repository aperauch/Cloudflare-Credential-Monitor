import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { requestLog, type AppEnv } from "./http.ts";
import { HttpError } from "./lib.ts";
import { createLogger, logPath } from "./log.ts";
import { api } from "./routes.ts";
import { claimRun, runScan } from "./scan/run.ts";

const app = new Hono<AppEnv>();

// Static assets get the same HSTS policy from public/_headers (decision 51).
app.use("/api/*", requestLog, secureHeaders({ strictTransportSecurity: "max-age=31536000; includeSubDomains" }));
app.route("/api", api);

// Only /api/* reaches the Worker (assets.runWorkerFirst), so this is the API's 404.
app.notFound((c) =>
  c.json({ error: { code: "not_found", message: `No API route for ${c.req.method} ${c.req.path}` } }, 404, { "Cache-Control": "no-store" }),
);

app.onError((error, c) => {
  const log = c.get("log") ?? createLogger({ method: c.req.method, path: logPath(c.req.path) });
  if (error instanceof HttpError) {
    if (error.status >= 500) log.error("api_error", error, { code: error.code });
    return c.json(
      { error: { code: error.code, message: error.message, ...(error.fields ? { fields: error.fields } : {}), ...(error.extra ?? {}) } },
      error.status,
      { "Cache-Control": "no-store", ...error.headers },
    );
  }
  log.error("api_unhandled_error", error);
  return c.json({ error: { code: "internal", message: "Something went wrong on the server. Try again." } }, 500, { "Cache-Control": "no-store" });
});

export default {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    const log = createLogger({ trigger: "cron", cron: controller.cron, scheduled_time: new Date(controller.scheduledTime).toISOString() });
    ctx.waitUntil(
      (async () => {
        try {
          const id = await claimRun(env.DB, { trigger: "cron", triggeredBy: null });
          await runScan(env, id, null, log.child({ run_id: id }));
        } catch (error) {
          if (error instanceof HttpError && error.status === 409) log.info("scan_skipped", { reason: "scan_running" });
          else log.error("scan_failed", error);
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
