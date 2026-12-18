import { bindings, defineConfig, triggers } from "cf/config";
import { DEFAULT_DATABASE_NAME, DEFAULT_WORKER_NAME, parseDeployment, scanSources, type Deployment } from "./deployment.ts";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

// The account, hostname, Access application, database, people, email, and sources come from deployment.json, which
// `npm run setup` writes (decision 62). This file holds what's the same for every deployment.

/** Stands in until setup has written deployment.json, so cf commands that don't build (sign-in) still work. */
const NOT_SET_UP: Deployment = {
  accountId: "",
  complianceRegion: "public",
  workerName: DEFAULT_WORKER_NAME,
  hostname: "notifier.example.com",
  database: { name: DEFAULT_DATABASE_NAME, id: "" },
  access: { teamDomain: "", aud: "" },
  admins: [],
  alertRecipient: "",
  email: { provider: "microsoft365" },
  sources: [],
};

async function loadDeployment(): Promise<Deployment | Error> {
  try {
    const file = await import("./deployment.json", { with: { type: "json" } });
    return parseDeployment(file.default);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND") return new Error("deployment.json is missing. Run npm run setup.");
    return error instanceof Error ? error : new Error(String(error));
  }
}

export default defineConfig(async ({ mode }) => {
  const loaded = await loadDeployment();
  // Builds and the dev server set a mode, and always need a complete deployment.json.
  if (loaded instanceof Error && mode !== undefined) throw loaded;
  const ready = !(loaded instanceof Error);
  const d = loaded instanceof Error ? NOT_SET_UP : loaded;
  const email = d.email.provider === "cloudflare" ? d.email : null;
  return {
    ...(ready ? { accountId: d.accountId } : {}),
    ...(d.complianceRegion === "fedramp-high" ? { complianceRegion: "fedramp-high" as const } : {}),
    worker: {
      name: d.workerName,
      // Matches the locally installed workerd runtime (2026-12-08).
      compatibilityDate: "2026-12-08",
      entrypoint,
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: ["/api/*"],
      },
      domains: [d.hostname],
      // Only the custom domain serves the app, so Cloudflare Access (phase 4) can't be bypassed.
      workersDev: false,
      previewUrls: false,
      // Workers Logs (structured JSON from worker/log.ts) and automatic traces of fetch, D1, and email calls (decision 53).
      observability: { enabled: true, traces: { enabled: true } },
      // Scan every 6 hours (UTC 00:00, 06:00, 12:00, 18:00), spec 4.3.
      triggers: [triggers.scheduled({ schedule: "0 */6 * * *" })],
      env: {
        DB: bindings.d1({ id: d.database.id, name: d.database.name }),
        // Read-only scanning tokens live in the Worker secrets named here (spec 5.8, 13.1).
        SCAN_SOURCES: bindings.json(scanSources(d)),
        // Cloudflare Email Service only; a Microsoft 365 deployment leaves these out (decision 58).
        ...(email
          ? {
              EMAIL: bindings.sendEmail({ allowedDestinationAddresses: email.allowedRecipients, allowedSenderAddresses: [email.from] }),
              ALERT_FROM: bindings.text(email.from),
              ALERT_FROM_NAME: bindings.text(email.fromName),
            }
          : {}),
        APP_URL: bindings.text(`https://${d.hostname}`),
        DEFAULT_ALERT_RECIPIENT: bindings.text(d.alertRecipient),
        ADMIN_EMAILS: bindings.text(d.admins.join(",")),
        // The Access application's issuer and audience; the Worker validates its JWT on every /api request.
        ACCESS_TEAM_DOMAIN: bindings.text(d.access.teamDomain),
        ACCESS_AUD: bindings.text(d.access.aud),
        // Secrets: AES-GCM key for stored secrets (32 bytes, base64) and one scanning token per source.
        CHANNEL_SECRET_KEY: bindings.secret(),
        ...Object.fromEntries(d.sources.map((s) => [s.secret, bindings.secret()])),
        // Local development only (.dev.vars): skips the Access check on localhost. Never part of a deployed build.
        DEV_ACCESS_EMAIL: mode === "development" && bindings.secret(),
      },
    },
  };
});
