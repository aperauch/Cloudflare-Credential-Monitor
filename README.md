# Credential expiry monitor

Dashboard and alerts for expiring Cloudflare credentials across multiple accounts: account and user API tokens,
Access service tokens, edge certificates (universal, advanced, custom, and custom hostname), Origin CA and
Authenticated Origin Pulls certificates, API Shield client certificates, account mTLS certificates, Access mTLS root
CAs, and Gateway certificates. The Overview at `/` summarizes them with activity for a chosen time range; each type
has its own page.

It also tracks **OAuth sign-ins to the Cloudflare API**: who signs in with `npx cf auth login`, `wrangler login`, or an
MCP server (the OAuth authorizations Cloudflare manages on each person's profile), with their clients, accounts, IP
addresses, requests, and recent changes, from each account's Audit Logs v2. The OAuth page (`/oauth`) shows them next
to the Access applications that use *managed OAuth* to issue tokens to CLIs and AI agents, a separate feature
(decisions 61 and 63). Neither has an expiry date the monitor can read, so neither sends alerts.

The approved design, including every decision made since (section 16), is in
[`docs/ux/ux-spec.md`](docs/ux/ux-spec.md). How the parts fit together, with diagrams, is in
[`ARCHITECTURE.md`](ARCHITECTURE.md). Deploying to a new account (`npm run setup`) and every admin task are in
[`RUNBOOK.md`](RUNBOOK.md).

Each deployment's hostname, account, database, and email addresses are in its own `deployment.json`, which isn't
committed.

## Status

| Phase | Scope | State |
| --- | --- | --- |
| 1. Scaffold | Vite + React + Tailwind v4 + Kumo, app shell, routes, fixture client | Done |
| 2. Static screens | Every screen, dialog, and state from fixtures; digest samples | Done (review fixes applied) |
| 3. API | Worker routes from D1, Access JWT check, admin checks | Done, deployed |
| 4. Platform | Cron scan, email and webhook digests, channel secret encryption | Done, deployed |
| 5. Overview and types | Overview with time ranges, type pages, 8 more certificate types (decisions 41–43) | Done, deployed |
| 6. Refinements | Time range picker with typed ranges and Local/UTC (44), scans scoped per page (45), thresholds per type (46), secrets kept as Worker secrets (47) | Done, deployed |
| 7. User tokens | Add your own user API token on Sources without the CLI (56), unmonitored tokens from the audit logs (57) | Done, deployed 2026-12-16 (migration 0006) |
| 8. Email delivery | Admins choose Cloudflare Email Service or Microsoft 365 on Notifications (58) | Done, deployed 2026-12-16; Microsoft 365 not yet tried with a real tenant |
| 9. Setup | `npm run setup`, `deploy`, and `teardown` from `deployment.json` (62) | Done; setup and teardown tested end to end in the lab |
| 10. OAuth | OAuth sign-ins to the Cloudflare API (cf CLI, Wrangler, MCP servers) from Audit Logs v2, and Access managed OAuth settings, on the OAuth page (61, 63, 68) | Done, deployed 2026-12-17 (migration 0007) |

## How it works

One Worker serves the dashboard (static assets) and the API under `/api/*` (Hono), and runs the scan on a Cron
Trigger every 6 hours (`0 */6 * * *`, UTC). Everything is stored in D1 (`credential-expiry-monitor`).

| Path | What it does |
| --- | --- |
| `deployment.json`, `deployment.ts` | This deployment's settings (account, hostname, D1, Access, admins, email, sources) and their check (decision 62) |
| `cloudflare.config.ts` | The Worker, its bindings, trigger, and domain, built from `deployment.json` |
| `scripts/setup.ts`, `deploy.ts`, `teardown.ts` | `npm run setup`, `deploy`, and `teardown`, with helpers in `scripts/lib.ts` |
| `worker/index.ts` | Entry point: `fetch` (API, security headers, errors) and `scheduled` (scan) |
| `worker/auth.ts` | Validates the Access JWT (`Cf-Access-Jwt-Assertion`) with `jose` against the team's signing keys |
| `worker/http.ts` | Middleware: request log, Access identity, same-origin writes, and admin-only writes (deny by default) |
| `worker/routes.ts`, `worker/routes/` | API routes from spec 13.2, one Hono sub-app per area |
| `worker/log.ts` | Structured JSON logs for Workers Logs |
| `worker/overview.ts` | `GET /api/overview`: credential totals now, and alerts, notifications, scans, and token usage in a time range |
| `worker/scan/` | Cloudflare API client (retries 429 and 5xx), per-source collection (`collect.ts`), D1 storage (`store.ts`), the run itself (`run.ts`) |
| `worker/scan/usage.ts`, `worker/usage-views.ts` | Token usage and OAuth sign-ins from Audit Logs v2: synced in whole hours, kept 8 days, with each token's owner for the unmonitored tokens list |
| `worker/oauth.ts` | The OAuth page: who signs in with OAuth (cf CLI, Wrangler, MCP servers), and managed OAuth findings (decisions 61 and 63) |
| `worker/sources.ts`, `worker/user-tokens.ts` | Every source (`SCAN_SOURCES` plus user tokens added on Sources) and the check a pasted user token must pass |
| `worker/alerts/` | Alert rules (dedupe keys, superseded, renewed, source failing) and digest delivery |
| `worker/crypto.ts` | AES-GCM for webhook URLs, auth header values, signing secrets, and dashboard user tokens; HMAC request signing |
| `shared/` | Credential types, status and threshold rules (`credentials.ts`), labels and type pages (`labels.ts`), the digest template, chart buckets (`overview.ts`), and the API types (`api.ts`), used by both the Worker and the dashboard |
| `src/pages/` | One file per screen; `CredentialsPage.tsx` also renders the type pages |
| `src/components/` | App shell, Scan now, freshness line, banners, the SVG bar chart, and the time range picker (`time-range/` loads when the picker is used) |
| `src/api/` | API client, TanStack Query hooks, and the fixtures (development only) |
| `migrations/` | D1 schema (0001–0006) |

A scan reads every source, 6 at a time, so one failing source can't stop the others. It records a result for
each (source, account, resource type), creates alert rows before sending anything, and then sends at most one
digest per channel. Failed deliveries are retried at each scan for 7 days. Only one scan runs at a time.

**Scan scopes (decision 45).** Scheduled scans and Scan now on the Overview, All credentials, and Sources scan
everything. Scan now on a credential type page scans only that page's credentials (`POST /api/scans` with
`{"scope": "edge-certificates"}`), and only that page's button shows "Scanning…". A scoped scan merges its results
into the source's coverage and sends alerts as usual, but the source failure streak, "Last scanned", and the member
list only change on full scans.

## Dashboard

| Route | Screen |
| --- | --- |
| `/` | Overview: needs action, expiring in 30 days, no expiry, totals by type, next to expire, admins, and activity (notifications, alerts, scans, API token requests, people using OAuth) for a time range |
| `/credentials` | All credentials, with tabs, filters, column chooser, and paging. `/?view=…` links from older digests redirect here |
| `/account-tokens`, `/user-tokens`, `/service-tokens`, `/edge-certificates`, `/origin-certificates`, `/mtls-certificates`, `/gateway-certificates` | Credential type pages: the same list for one group of types, with their own Scan now |
| `/credentials/:id` | Credential detail: expiry, details, usage (API tokens), renewal steps, and alert history |
| `/oauth` | OAuth: who signs in to the Cloudflare API with OAuth (cf CLI, Wrangler, MCP servers) in the last 7 days, with clients, accounts, IP addresses, requests, and recent changes; and Access applications with managed OAuth, checked against Cloudflare's recommendation |
| `/alerts`, `/sources`, `/notifications`, `/admins` | Alert history, scanning sources and recent scans, channels and alert thresholds, and admins |

The Overview's time range picker has the Cloudflare dashboard's presets (last 30 minutes to last 30 days), a
custom range box that accepts durations ("3h", "last 2 days") and phrases ("yesterday 9am to now", "since Monday",
"Dec 3 to Dec 5"), a calendar, Start and End date-time fields, and a Local/UTC switch that the browser remembers.
The range is kept in the URL (`?range=24h` or `?from=…&to=…`). Charts are hand-drawn SVG; the picker's packages
(`react-aria-components`, `@internationalized/date`, `chrono-node`) are the only ones added for a single feature
(decision 44) and load only when the picker is used.

Alert thresholds (Notifications) are set per group: API tokens, Access service tokens, Cloudflare-managed edge
certificates, custom certificates, origin certificates, client and mTLS certificates, Access mTLS root CAs, and
Gateway certificates. Root CAs default to 90, 60, 30, 14, 7, and 1 days; the others to 30, 14, 7, and 1 (edge
certificates 14, 7, and 1, inside Cloudflare's renewal window).

## Access

Each deployment is behind a Cloudflare Access application, "Credential expiry monitor", that `npm run setup` creates
or reuses, with an Allow policy for the people chosen during setup (`access.allow` in `deployment.json`). People sign
in with the team's identity providers; SSO logins must present an allowed email. To let someone else in, add them to
that policy in Zero Trust (RUNBOOK 3.1).

The Worker checks the Access JWT on every `/api` request with `jose` (audience `ACCESS_AUD`, issuer
`https://ACCESS_TEAM_DOMAIN`, RS256). Admins can change channels, thresholds, mutes, and the admin list; everyone
else who gets through Access can view and run Scan now. Every write needs an admin unless it's on the allow list in
`worker/http.ts` (only `POST /api/scans`), so a new write route is admin-only by default. `ADMIN_EMAILS` lists the permanent admins. Add or remove other
admins on the **Admins** page; people show up there after they first sign in. The account menu at the bottom of the
sidebar has the color theme (System, Light, Dark) and **Sign out**.

## Commands

```sh
npm install
npm run setup      # sets up a new account and deploys (RUNBOOK 2); safe to run again
npm run dev        # cf dev: Vite + the Worker runtime at http://localhost:5173
npm run typecheck  # tsc -b (app, Vite config, Worker, scripts)
npm run build      # production build; fixture code is compiled out
npm run deploy     # types, tsc -b, new D1 migrations, then cf deploy (production build, no fixtures)
npm run teardown   # deletes what setup created: Worker, D1 and its data, Access app and policy, tokens
npm run digests    # renders the sample alert email and webhook payloads into docs/ux/screenshots/
npm run docs:pdf   # renders ARCHITECTURE.md with its diagrams to ARCHITECTURE.pdf (needs pandoc and Google Chrome)
npm run types      # regenerates .cloudflare/types after changing cloudflare.config.ts or deployment.json
```

The project uses the `cf` CLI with `cloudflare.config.ts`, which reads `deployment.json`. It doesn't use a Wrangler
config. `cf` uses `CLOUDFLARE_API_TOKEN` (or the older `CF_API_TOKEN`) when it's set, and the `npx cf auth login`
sign-in otherwise. `CLOUDFLARE_ACCOUNT_ID` overrides `accountId` for plain `npx cf` commands; `npm run setup`,
`deploy`, and `teardown` always use the account in `deployment.json`. Until `deployment.json` is complete, only `cf`
commands that don't build work. For commands `cf` doesn't support yet, run Wrangler with the Worker name:

```sh
npx wrangler secret put SCAN_TOKEN_PROD --name cf-token-expiration-notifier
npx wrangler tail cf-token-expiration-notifier
```

`SCAN_TOKEN_PROD` is an example: use each source's `secret` from `deployment.json`, which setup names after the
source.

### Logs and kill switches

Logs are JSON objects in Workers Logs (dashboard: **Workers & Pages** > `cf-token-expiration-notifier` > **Observability**), and
traces are on. Filter on `event`: `api_request` (one per request, with `status`, `duration_ms`, `user_id` = the Access
user ID, and `request_id` = Ray ID), `authn_failed`, `authz_denied`, `api_unhandled_error`, `scan_finished`, `scan_failed`,
`scan_skipped`, `usage_sync_failed`, and `source_scan_crashed` (with `run_id`). Logs never hold email addresses (decision 67); admin changes,
with who made them, are in the D1 `audit_log` table.

To stop part of the monitor without a deploy:

| Stop | How |
| --- | --- |
| Alerts | Turn off every channel on **Notifications** (or `UPDATE channels SET enabled = 0` in D1) |
| Scheduled scans | Delete the Cron Trigger in the dashboard (**Workers & Pages** > the Worker > **Triggers**). The next `npm run deploy` adds it back |
| Dashboard access | Change the Access policy "Credential expiry monitor - allowed users" |
| Everything | Remove the custom domain or disable the Worker's routes in the dashboard |

### Database

```sh
npx cf d1 migrations apply <database id> --local   # local D1 for npm run dev
npx cf d1 migrations apply <database id>           # production (npm run deploy does this)
npx cf d1 query <database id> --sql "SELECT id, scope, status FROM scan_runs ORDER BY started_at DESC LIMIT 5"
```

`npm run deploy` applies new migrations to production before it deploys the Worker that uses them.

### Secrets

| Secret | What it is |
| --- | --- |
| `SCAN_TOKEN_PROD` (one per source) | Read-only account API token for an account source (its `secret` in `sources`) |
| `CHANNEL_SECRET_KEY` | 32 random bytes, base64 (`npm run setup` generates it). Encrypts webhook secrets and the user tokens people add on Sources in D1. Changing it makes them unreadable, so re-enter webhook secrets and replace those tokens after a change. |

`cf deploy` requires every secret. `npm run setup` uploads them with the first deploy (through a temporary
`--secrets-file`); change one later with `npx wrangler secret put`.

In production these are Worker secrets: encrypted by Cloudflare, write-only (nobody can read them back), and only
available to this Worker. `.dev.vars` is read only by `cf dev` and should hold different values: its own random
`CHANNEL_SECRET_KEY` and, ideally, a separate read-only scanning token. `CHANNEL_SECRET_KEY` is the AES-256-GCM key
for each webhook channel's URL, auth header value, and signing secret in D1, so the database alone never exposes
them. Cloudflare Secrets Store (`bindings.secretsStoreSecret()`) isn't used (decision 47): it adds central
management, roles, and audit logs, which matter if several Workers share a secret or policy requires a central store.

### Sources

`sources` in `deployment.json` lists the scanning tokens (the `SCAN_SOURCES` variable). Each entry names its Worker
secret, which `cloudflare.config.ts` declares:

```json
{ "id": "prod", "kind": "account", "accountId": "<account ID>", "secret": "SCAN_TOKEN_PROD" }
{ "id": "user-alex", "kind": "user", "secret": "SCAN_TOKEN_USER_ALEX" }
```

Account tokens need these read permissions:

| Permission | Covers |
| --- | --- |
| Account API Tokens Read | Account API tokens |
| Access: Service Tokens Read | Access service tokens |
| Zone Read and SSL and Certificates Read (all zones) | Edge, custom, custom hostname, Origin CA, Authenticated Origin Pulls, and API Shield client certificates |
| Account Settings Read (optional) | User token coverage, **token usage** (who calls each API token, from which IPs labeled Cloudflare Worker, Cloudflare network, or External, with which client, and how often over the last 7 days), and **OAuth sign-ins** (decision 63), from the account's Audit Logs v2 |
| Account: SSL and Certificates Read (optional) | Account mTLS certificates |
| Access: Mutual TLS Certificates Read (optional) | Access mTLS root CAs |
| Zero Trust Read (optional) | Gateway certificates, and managed OAuth settings of Access applications (decision 61; Access: Apps and Policies Read also works for those) |

Without an optional permission, those credentials are left out and Sources and the type page say which permission
to add; the source still counts as OK. Editing a token's permissions keeps its value, so no secret changes. Set a
new source's secret before the deploy that adds it, or run `npm run setup` again, which asks for the token.

**User tokens** need API Tokens Read and User Details Read in a User policy, and nothing else. Cloudflare only shows a
user's tokens to that user, so each person adds their own read-only token: on **Sources**, **Add your user API
token** shows how to create it in the Cloudflare dashboard, and the pasted token is checked with Cloudflare and
stored encrypted in D1 (`user_sources`), with no CLI or deploy (decision 56). Viewers can add only their own token;
admins can add anyone's. With Account Settings Read on an account source, Sources also lists API tokens used in the
last 7 days that no source monitors, with their owners (decision 57).

To stop scanning a source, remove its entry from `sources` and deploy. The next full scan retires its credentials:
they show as Removed ("isn't monitored anymore"), stop alerting, and are deleted after 30 days (decision 55). Adding
the source back restores them.

## Repository

Keep `.dev.vars`, `.cloudflare/`, `deployment.json`, and `.har` files out of version control; `.gitignore`
already excludes them. Merging a change doesn't deploy it: run `npm run deploy`.

## Local development

`.dev.vars` (not deployed) holds local secrets:

```sh
DEV_ACCESS_EMAIL=you@example.com   # skips the Access check, only on localhost and only in development mode
CHANNEL_SECRET_KEY=...             # node -p "require('node:crypto').randomBytes(32).toString('base64')"
SCAN_TOKEN_PROD=...                # a read-only scanning token
```

Run a scan locally. Writes need a same-origin `Origin` and JSON (spec 12):

```sh
# Like Scan now: every credential, or one type page with "scope"
curl -X POST http://localhost:5173/api/scans -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d '{}'
curl -X POST http://localhost:5173/api/scans -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d '{"scope":"origin-certificates"}'

# The scheduled scan, through Local Explorer
curl -X POST "http://localhost:5173/cdn-cgi/local/explorer/api/local/scheduled?worker=cf-token-expiration-notifier" \
  -H "Content-Type: application/json" -d '{"cron":"0 */6 * * *"}'
```

Locally, Email Service emails aren't delivered; the simulator writes them to `.cloudflare/tmp/email/`.

## Fixtures (development)

The dashboard uses the real API by default. Add these query parameters to switch to sample data. They're
remembered for the browser tab (an empty value clears one):

- `?fixture=<name>`: the API client returns that fixture (names in `src/lib/overrides.ts` and spec 13.3).
- `?role=admin|viewer`, `?theme=light|dark`, `&fail=mutations`.

Fixtures use a fixed clock (2026-12-10 19:00 UTC) and neutral sample names (Acme, `example.com`). The `default`
fixture has 230 credentials of every type, and `/api/overview` is worked out from it. Dialogs open from the URL too,
for example `/credentials/crd_default?mute=1`, `/sources?run=run_partial`, `/sources?add=1` (or `?add=user`),
`/notifications?channel=new`, `/notifications?confirm=delete:chn_email`, and `/notifications?email=1` (email
delivery; try `notifications-m365` and `notifications-no-email-binding`). The OAuth page has `oauth-signins-*` and
`oauth-apps-*` fixtures, and never-issued certificates `detail-cert-never-issued` and `detail-cert-covered`.
Production builds leave fixtures out.
A leftover fixture shows "Credential not found" for real IDs; clear it with `?fixture=&role=&theme=`.

`npm run digests` builds the `email-default`, `email-mixed`, and `email-source-only` samples from the `default`
fixture with the same template the Worker sends (`shared/digest.ts`). It writes `.html`, `.txt` (with the
subject), and `-webhook.json` files, and fails if a sample contains a leak report URL or a token value.

## Email

- Sender: `email.from` in `deployment.json`, on a domain onboarded to Email Sending.
- Recipient: `alertRecipient` in `deployment.json`, seeded as the "Alert email" channel on first use. The `EMAIL`
  binding only allows the addresses in `email.allowedRecipients` and that sender; add recipients to `email.allowedRecipients` in `deployment.json`,
  otherwise sends to other addresses fail with `E_RECIPIENT_NOT_ALLOWED`.
- Microsoft 365 (decision 58): admins can switch email to a mailbox in the organization's Microsoft 365 tenant under
  **Notifications > Email delivery**, with no deploy. The Worker gets an app-only Microsoft Graph token (client
  credentials) and calls `sendMail` (`worker/email.ts`); the client secret is encrypted in D1 `settings`. The
  `EMAIL` binding and `ALERT_FROM` are optional: with `"email": { "provider": "microsoft365" }` in `deployment.json`
  the build leaves them out.
  Setup steps (Entra app registration, Exchange RBAC for Applications scoped to the sender) are in RUNBOOK 3.11.
  Locally, Microsoft 365 sends real email, since only Email Service has a simulator.
