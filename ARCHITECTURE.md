# Architecture

The credential expiry monitor watches every Cloudflare credential that can expire, across one or more accounts, and
warns people before anything expires:

- Account and user API tokens
- Access service tokens
- Edge, custom, and custom hostname certificates
- Origin CA and Authenticated Origin Pulls certificates
- API Shield client certificates
- Account mTLS certificates, Access mTLS root CAs, and Gateway certificates

It also tracks **OAuth sign-ins to the Cloudflare API**: who signs in with `npx cf auth login`, `wrangler login`, or an
MCP server, through the OAuth authorizations Cloudflare manages on each person's profile. Cloudflare doesn't list
those authorizations, so the monitor reads the OAuth requests in each account's Audit Logs v2 instead: up to 25,000
audit log events per account in each sync, catching up over the next syncs when there are more (decision 63). It
also checks the settings of Access applications that use *managed OAuth*, a separate feature that issues tokens to
CLIs and AI agents (decision 61). Neither has an expiry date the monitor can read, so both are shown on the OAuth page
and neither sends alerts.

It's one Cloudflare Worker with a React dashboard, a Hono API, a scan every 6 hours, a D1 database, and email and
webhook alerts.

*Last updated 2026-12-17. Names like `notifier.<domain>` are placeholders; a deployment's real values are in
`deployment.json`.*

This document explains how the parts fit together. For the other documents:

- Deploying and running the app: [RUNBOOK.md](RUNBOOK.md)
- Commands and local development: [README.md](README.md)
- The full design and behavior spec, with every decision (section 16): [docs/ux/ux-spec.md](docs/ux/ux-spec.md)
- A printable copy of this document with the diagrams: [ARCHITECTURE.pdf](ARCHITECTURE.pdf), made with `npm run docs:pdf`

The diagrams are in [`docs/diagrams/`](docs/diagrams/). Each SVG has a PNG copy at twice the size next to it, for
tools that don't show SVG.

| # | Diagram | Shows |
| --- | --- | --- |
| 1 | [Architecture overview](#1-overview) | Every component and how they connect |
| 2 | [Worker bindings and settings](#2-the-worker-and-its-bindings) | What `cloudflare.config.ts` declares |
| 3 | [Request flow](#3-request-flow-and-security-layers) | Browser → Access → Worker middleware → D1, and outbound calls |
| 4 | [Scan process](#4-the-scan) | The 9 steps of a scan run |
| 5 | [Alert lifecycle](#5-alerts-and-delivery) | How a finding becomes a delivered message |
| 6 | [Data model](#6-data-model) | The 17 D1 tables |
| 7 | [Deployment](#8-deployment) | Steps to stand the app up in a new account |

## 1. Overview

![Architecture overview](docs/diagrams/01-architecture-overview.svg)

- **People** open `https://notifier.<domain>`. Cloudflare Access signs them in through the identity provider and lets
  through only the emails its policy allows.
- **The Worker** `cf-token-expiration-notifier` does three jobs:
  - It serves the dashboard as static assets.
  - It answers `/api/*` with a Hono app.
  - It runs the scan when the Cron Trigger fires, or when someone selects **Scan now**.
- **The scan** calls the Cloudflare API with a read-only token for each *source* (an account, or one person's user
  tokens). It stores what it finds in **D1** and creates alerts. Account sources are Worker secrets; people add their
  own user tokens on the Sources page, and those are stored encrypted in D1 (decision 56).
- **Alerts** go out as one *digest* per scan to each enabled *channel*: **email** or an HTTPS **webhook**. Email goes
  through **Email Service** (the `send_email` binding) or, if an admin chooses it on Notifications, a mailbox in the
  organization's **Microsoft 365** tenant through Microsoft Graph (decision 58).
- **The usage sync** runs after each scan. It reads each account's Audit Logs v2 for requests made with API tokens
  (who uses each token, from where) and with OAuth sign-ins (who signs in with the cf CLI, Wrangler, or an MCP server),
  and keeps 8 days of both (decisions 37 and 63).
- **Workers Logs and traces** record every request and scan.

Everything runs inside one Cloudflare account. The accounts being scanned can be other accounts: a source only needs
a token that can read them.

### Design choices

The spec's decisions table explains each choice.

| Choice | Why |
| --- | --- |
| One Worker with static assets | One deploy, one hostname, one Access app. The dashboard and API can't drift apart. |
| Cron Trigger, not Workflows | A scan takes seconds. Retries, de-duplication, and run history are plain code in D1 (decision 15). |
| D1 | Relational queries for lists, filters, alert history, and de-duplication keys. Small data (thousands of rows). |
| Worker secrets, not Secrets Store | The secrets are used by this Worker only. They're encrypted and write-only (decision 47). |
| User tokens pasted in the dashboard, encrypted in D1 | Cloudflare only lets a token's owner list their user tokens, so each person supplies one. Pasting it on Sources needs no CLI or deploy (decision 56). |
| Cloudflare Access plus JWT validation in the Worker | Access decides who can sign in. The Worker validates the JWT again, so it doesn't depend on Access alone (decision 50). |
| Read-only scanning tokens | The monitor can't change anything in the accounts it watches. |
| OAuth sign-ins from the audit logs, without alerts | Cloudflare doesn't list OAuth authorizations or say when they end, but Audit Logs v2 records every request made with one (decision 63). |
| Digests instead of one message per alert | At most one message per channel per scan, so alerts don't flood anyone (decision 4). |
| Email through Email Service or Microsoft 365, chosen in the dashboard | An organization whose mail is Microsoft 365 (NIST) can send from its own tenant, under its own SPF, DKIM, and DMARC, without onboarding a sending domain or deploying (decision 58). |

## 2. The Worker and its bindings

![Worker bindings and settings](docs/diagrams/02-worker-bindings.svg)

Everything is declared in [`cloudflare.config.ts`](cloudflare.config.ts) and deployed with the `cf` CLI. There's no
Wrangler config. What differs between deployments (account, hostname, D1, Access, admins, email, and sources) comes
from `deployment.json`, which `npm run setup` writes and `deployment.ts` checks (decision 62). The `Env` type the code
uses is generated from the config, so a typo in a binding name fails the type check.

| Binding | Type | Used for |
| --- | --- | --- |
| `DB` | D1 database `credential-expiry-monitor` | All state (section 6) |
| `EMAIL` | `send_email`, optional | Email digests and tests through Email Service. `allowedSenderAddresses` and `allowedDestinationAddresses` limit who it can send from and to. Leave it out (with `ALERT_FROM`) to send only through Microsoft 365 (decision 58). |
| `SCAN_SOURCES` | JSON variable | The list of sources: `id`, `kind` (`account` or `user`), `accountId`, optional `label`, and the name of the secret that holds its token |
| `SCAN_TOKEN_*` | Secret, one per source in `SCAN_SOURCES` | The read-only API token for that source. User tokens added on the Sources page aren't secrets; they're in D1 `user_sources`. |
| `CHANNEL_SECRET_KEY` | Secret | 32-byte AES-256-GCM key that encrypts webhook URLs, auth header values, signing secrets, dashboard user tokens, and the Microsoft 365 client secret in D1 |
| `ADMIN_EMAILS` | Text | Permanent admins. Can't be removed in the UI, so there's always one admin. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Text | Issuer and audience of the Access JWT |
| `APP_URL` | Text | Dashboard links in emails and webhooks |
| `ALERT_FROM`, `ALERT_FROM_NAME` | Text, optional | Email Service sender. Microsoft 365's sender is set on Notifications. |
| `DEFAULT_ALERT_RECIPIENT` | Text | The first scan creates an "Alert email" channel for this address, once |
| `DEV_ACCESS_EMAIL` | Secret, development mode only | Skips Access on `localhost` during `npm run dev`. It's never part of a deployed build. |

Worker settings:

- The custom domain is the only way in: `workersDev` and `previewUrls` are off.
- `runWorkerFirst: ["/api/*"]` sends API calls to the Worker. Every other path is a static file, with `index.html` as
  the single-page-app fallback.
- `public/_headers` adds security headers to static files.
- The Cron Trigger is `0 */6 * * *` (UTC).
- Workers Logs and traces are on.

## 3. Request flow and security layers

![Request flow](docs/diagrams/03-request-flow.svg)

A request passes these layers in order. Access, sign-in, the CSRF check, and the admin check can each refuse it:

1. **Cloudflare Access** (at the edge). If there's no valid session, the browser is sent to the Access login page and
   the identity provider, and comes back with a `CF_Authorization` cookie. Access adds a signed JWT
   (`Cf-Access-Jwt-Assertion`) to every request it lets through.
2. **Routing.** `/api/*` runs the Worker. Everything else is a static file.
3. **Middleware** (`worker/http.ts`), in order:

   | # | Middleware | What it does |
   | --- | --- | --- |
   | 1 | `requestLog` | Sets up a request-scoped logger (request ID = Ray ID) and logs one `api_request` line with the status and duration |
   | 2 | `secureHeaders` | HSTS, `nosniff`, `X-Frame-Options`, and `Referrer-Policy` |
   | 3 | `noStore` | `Cache-Control: no-store` on every API response |
   | 4 | `authenticateRequest` | Verifies the JWT with `jose`: RS256 only, issuer, audience, and expiry. Signing keys are fetched with a 5 s timeout and cached. The email's role is **admin** if it's in `ADMIN_EMAILS` or the `admins` table, otherwise **viewer**. Fails closed with `401`. |
   | 5 | `sameOriginWrites` | CSRF protection: writes need a same-origin `Origin` header (`403`) and `Content-Type: application/json` (`415`) |
   | 6 | `adminWrites` | Every write needs an admin unless it's on the allow list (`POST /api/scans`, `POST /api/sources/user-tokens`, and `DELETE /api/sources/:id`): deny by default (`403`). The two source routes check in the handler that the token is the user's own; removing someone else's is a `404`, the same as a missing one. Every denial logs `authz_denied` with a reason code (`missing_role`, `tenant_mismatch`, `policy_denied`) and the source IP. |

4. **The route** (`worker/routes/*.ts`) reads the body as a JSON object (anything else is `400`), checks each field it
   uses (a missing, invalid, or wrong-type field is `422` with a message for that field), and runs parameterized D1
   queries. Every change is written to `audit_log` and logged as an `audit_event`.

Errors use one JSON shape: `{ "error": { "code", "message", "fields"? } }`. Unexpected errors return a generic `500`
and log `api_unhandled_error` with the stack.

### Outbound connections

| From | To | Details |
| --- | --- | --- |
| Scan | `api.cloudflare.com/client/v4` | GET only, with a read-only Bearer token, `redirect: "manual"`. 20 s timeout per call, up to 4 tries on `429` and `5xx` with backoff, jitter, and `Retry-After`. |
| Adding a user token | `api.cloudflare.com/client/v4` | GET `/user/tokens/verify`, `/user`, and `/user/tokens/{id}` with the pasted token, before it's stored |
| Sign-in check | `<team>.cloudflareaccess.com/cdn-cgi/access/certs` | Access signing keys (JWKS), cached for 10 minutes |
| Digests and tests | Email Service, through the `EMAIL` binding | Sender and recipients are limited by the binding |
| Digests and tests, saving email delivery | Microsoft identity platform and Graph: `login.microsoftonline.com` and `graph.microsoft.com` (Global or GCC), or `login.microsoftonline.us` and `graph.microsoft.us` / `dod-graph.microsoft.us` (GCC High, DoD) | Only when Microsoft 365 is chosen (decision 58). Client-credentials token (cached in memory, about an hour), then `POST /v1.0/users/{sender}/sendMail`. No redirects; 10 s per call and 20 s per send; a `401` gets a new token and one retry. Fixed hosts: admins enter a tenant ID, not a URL. |
| Digests and tests | Webhook receivers | HTTPS POST to public hostnames only: no IP addresses, internal names, or credentials in the URL. `redirect: "manual"`, 10 s timeout, optional auth header and `X-Signature-256` (HMAC-SHA256 of the body). |

## 4. The scan

![Scan process](docs/diagrams/04-scan-process.svg)

`worker/scan/run.ts` runs the same steps for the Cron Trigger and for **Scan now**:

1. **Claim the run.** Only one scan runs at a time. A run with a heartbeat less than 30 s old blocks new ones: Scan
   now gets `409`, and the cron logs `scan_skipped`.
2. **Seed defaults.** On the very first run only, it creates the "Alert email" channel.
3. **Collect** from every source, 6 at a time (`worker/scan/collect.ts`): `SCAN_SOURCES` plus the user tokens added
   on Sources, decrypted from D1 (`worker/sources.ts`). A failing source can't stop the others.
   - Account sources read account API tokens and Access service tokens.
   - They also read every zone, 4 at a time: certificate packs plus custom, custom hostname, origin, AOP, and client
     certificates. A pack whose validation timed out records the active pack in the same zone that covers all its
     hostnames, if any; while that certificate is valid the pack is OK instead of needing action (decision 64).
   - Then account mTLS, Access mTLS, and Gateway certificates, and the account's members.
   - Full scans also read the account's Access applications and keep the managed OAuth settings of those that use it
     (grant session, access token lifetime, client registration). Cloudflare doesn't list the OAuth grants themselves,
     so the OAuth page flags settings longer than Cloudflare recommends instead (decisions 61 and 63). It doesn't alert.
   - User sources read that user's API tokens.
   - A `403` on an optional type hides that type instead of failing the source.
4. **Store** the results.
   - Credentials are upserted, then marked removed or "not refreshed" per scope, type, and zone.
   - Each source's state is updated: status, failure streak, and coverage.
   - Errors are recorded per run.
   - A full scan also retires sources that are no longer configured (in `SCAN_SOURCES` or as dashboard user tokens):
     their credentials are marked removed ("isn't monitored anymore") and stop alerting (decision 55). With no
     sources at all, it retires nothing. Removing a dashboard user token retires its credentials right away.
5. **Sync token usage and OAuth sign-ins** from Audit Logs v2, in whole hours (kept 8 days), in one read of both
   `actor_context=api_token` and `actor_context=oauth` events. This shows who calls each API token, from where, and
   how often. It also keeps each token's owner (`actor.type`, `actor.email`, token name) in `token_actors`, so Sources
   can list tokens that no source monitors (decision 57). OAuth requests (`npx cf auth login`, `wrangler login`, MCP
   servers) go to `oauth_activity_hourly`, `oauth_users`, and `oauth_events` for the OAuth page; Cloudflare doesn't
   list OAuth authorizations themselves (decision 63).
6. **Evaluate alerts** (section 5) and end mutes that have run out.
7. **Send digests**, one per enabled channel.
8. **Clean up** old data: scan runs after 90 days, alerts after 365 days, removed credentials after 30 days, and the
   audit log after 365 days.
9. **Finish**: the run is succeeded, partial, or failed, and the scan logs `scan_finished`.

A type page's **Scan now** sends a `scope` and reads only that page's credential types (decision 45). Scoped scans
don't move a source's failure streak or "Last scanned".

## 5. Alerts and delivery

![Alert lifecycle](docs/diagrams/05-alert-lifecycle.svg)

- **What alerts.** These create an alert:
  - A credential within one of its thresholds (set per credential group on Notifications)
  - A credential that has expired
  - A credential that needs attention: a leaked service token, or a certificate renewal failing or timed out
  - A source that failed 2 scans in a row
- **What doesn't.** Muted and disabled credentials don't alert, except leak reports.
- **No duplicates.** Each alert has a unique key, for example (credential, threshold, expiry date), and is written
  before anything is sent, so a retry or a crash can't send it twice. A renewal (new expiry date) starts a new cycle.
- **Digests.** Each scan sends each enabled channel at most one digest with every new alert plus that channel's failed
  deliveries from the last 7 days. Failed deliveries are retried at every scan for 7 days. Admins can also select
  **Retry failed deliveries** on Alert history.
- **First scan.** Nothing is held back on a new deployment: the first digest lists every credential that's already
  expired or within a threshold.
- **Formats.** Emails come in HTML and plain text (Microsoft Graph gets the HTML version only). Webhooks are JSON (`credential_expiry.digest`, version 1). Messages
  never contain token values, client secrets, or leak report URLs. The full format is in spec section 5.10.

## 6. Data model

![Data model](docs/diagrams/06-data-model.svg)

| Area | Tables |
| --- | --- |
| Inventory | `credentials` (one row per credential seen, with JSON details and why it was removed), `mutes` |
| Scans and sources | `scan_runs` (with a heartbeat), `scan_errors`, `source_state` (latest result per source, including the account's members and Access applications with managed OAuth, decision 61), `user_sources` (user tokens added on Sources, encrypted; decision 56) |
| Alerts | `alerts` (unique `dedupe_key`, JSON snapshot of the subject), `alert_deliveries` (one per alert and channel), `channels` (secrets encrypted) |
| Token usage | `token_usage_hourly`, `token_usage_events`, `usage_sync`, `token_actors` (each token's owner from the audit logs; decision 57) |
| OAuth sign-ins | `oauth_activity_hourly` (requests per person, hour, IP, and client), `oauth_users` (each person's email), `oauth_events` (recent changes); decision 63 |
| Admin | `settings` (thresholds, source-failure switch, email delivery with the encrypted Microsoft 365 client secret; decision 58), `admins`, `users` (who has signed in), `audit_log` |

The schema is in [`migrations/`](migrations/). `npm run deploy` applies new migrations to production before it deploys
the Worker that needs them. D1 binds JavaScript numbers as REAL, so the code buckets and divides in JavaScript, not SQL.

## 7. Security

| Area | How it's handled |
| --- | --- |
| Exposure | Only the custom domain serves the app, behind a Cloudflare Access application. `workers.dev` and Preview URLs are off. The Cron Trigger has no network entry point. |
| Sign-in | Access at the edge. The Worker verifies the Access JWT again with `jose` and refuses anything it can't verify (`401`). |
| Roles | Two roles. Every write is admin-only unless it's on an allow list: **Scan now**, and adding or removing your own user token. Admins come from `ADMIN_EMAILS` and the D1 `admins` table. |
| Cross-site requests | Writes need a same-origin `Origin` header and a JSON body type. |
| Secrets | Account scanning tokens and `CHANNEL_SECRET_KEY` are Worker secrets: encrypted by Cloudflare, write-only, and only visible to this Worker. Webhook URLs, auth header values, signing secrets, user tokens added on Sources, and the Microsoft 365 client secret are encrypted in D1 with AES-256-GCM and never sent back to the browser. User tokens and the client secret are bound to their row (additional authenticated data), so a copy in another column can't be decrypted; the client secret is also bound to the tenant and app it was entered for. |
| Least privilege | Scanning tokens only have read permissions. A pasted user token may hold only API Tokens Read and User Details Read, checked when it's added and at every scan, and must have an end date. The monitor can't change Cloudflare resources. |
| Stored secrets | Each has an owner (who added it, in `audit_log`) and a rotation schedule (a user token's end date, the Microsoft 365 secret's expiry date). Removing a user token or the Microsoft 365 settings deletes the stored secret (decision 59). |
| Outbound calls | Webhooks only go to public HTTPS hostnames, redirects aren't followed, and every outbound call has a timeout. Microsoft 365 email only calls Microsoft's fixed hosts for the chosen cloud. The setup steps limit the Microsoft app to the one sender mailbox (Exchange RBAC for Applications), not tenant-wide Mail.Send, and recommend an Exchange mail flow rule that keeps its mail inside the organization. Each admin can send 20 tests per 10 minutes. |
| Data held | Credential metadata: names, IDs, expiry dates, owner emails, and the IPs that used each API token. For OAuth sign-ins: each person's user ID and email, IP addresses, clients, and up to 25 recent changes per person and account, kept 8 days. No credential values, apart from the encrypted channel secrets, the encrypted read-only user tokens, and the encrypted Microsoft 365 client secret. |
| Data classification | **Restricted**: the database holds credentials (encrypted) and personal data (owner emails, caller IPs, and the emails and IPs of people who sign in with OAuth). D1 encrypts at rest, every connection uses TLS, and secrets are also encrypted in the application with AES-256-GCM (decision 60). |
| Audit and logs | `audit_log` records every admin change (email delivery changes and tests included), manual scan, added, replaced, or removed user token, and system action (retired sources, automatic unmutes). Each row is also an `audit_event` log line. Workers Logs records every request, failed sign-in, and refused action, as JSON with the Ray ID and the Access user ID. Secret values and email addresses are never logged (decision 67); `audit_log` has the addresses. |
| Browser hardening | HSTS, `nosniff`, and no framing on every response. API responses aren't cached. |

**If an account is compromised.**

- A compromised **admin** can change alert settings, mute credentials, send test messages to public HTTPS hosts,
  add or remove user tokens, and point email delivery at another Microsoft 365 app.
- A compromised **viewer** can read credential metadata, start scans, and add or remove their own user token.
- Neither can read token values or change anything in the scanned accounts: every stored token is read-only.

The emergency stops are in [RUNBOOK.md](RUNBOOK.md), section 7. The full threat model is in spec section 12.

## 8. Deployment

![Deployment](docs/diagrams/07-deployment.svg)

`npm run setup` (`scripts/setup.ts`) deploys to a new account. It asks for the hostname, admins, email, and accounts
to scan; creates or reuses the Access application, the D1 database, the encryption key, and the scanning tokens; writes
`deployment.json`; applies the migrations; deploys; and checks that the hostname redirects to Access. Access and the
database come before the first deploy, so the dashboard is never reachable without sign-in. It's safe to run again.

- `npm run deploy` type-checks, applies new migrations, then deploys (`scripts/deploy.ts`), so new code never meets an
  older schema.
- `npm run teardown` deletes what setup created: the Worker, the database and its data, and the Access application,
  policy, and tokens it made.
- All three use the account in `deployment.json`, even when the shell exports `CLOUDFLARE_ACCOUNT_ID` for another
  account. Secrets go up through a private temporary file that's deleted afterwards, and are never printed.

The step-by-step guide is in [RUNBOOK.md](RUNBOOK.md#2-deploy-to-a-new-cloudflare-account).

## 9. Code map

| Path | What it holds |
| --- | --- |
| `cloudflare.config.ts` | Worker, bindings, triggers, domain, observability |
| `deployment.json`, `deployment.ts` | This deployment's settings, and the check that lists what's missing or wrong |
| `scripts/setup.ts`, `scripts/deploy.ts`, `scripts/teardown.ts`, `scripts/lib.ts` | `npm run setup`, `deploy`, and `teardown`, and their helpers for the `cf` CLI and questions |
| `worker/index.ts` | Entry point: `fetch` (security headers, request log, errors, JSON 404) and `scheduled` |
| `worker/http.ts` | Middleware and the `AppEnv` type |
| `worker/auth.ts` | Access JWT verification with `jose`, and roles |
| `worker/routes.ts`, `worker/routes/` | API routes, one Hono sub-app per area |
| `worker/scan/` | Cloudflare API client, collectors, storage, the run, usage sync |
| `worker/sources.ts`, `worker/user-tokens.ts` | Every source (`SCAN_SOURCES` plus dashboard user tokens) and their tokens; the check a pasted user token must pass |
| `worker/usage-views.ts` | Usage numbers and the unknown tokens list for the API |
| `worker/oauth.ts` | The OAuth page's data: sign-ins from the audit log tables, and managed OAuth findings |
| `worker/alerts/` | Alert rules (`evaluate.ts`) and digest delivery (`deliver.ts`, including webhook URL rules) |
| `worker/crypto.ts` | AES-GCM for channel secrets and dashboard user tokens, HMAC signing |
| `worker/log.ts` | Structured JSON logs |
| `shared/` | Credential types, status and threshold rules, labels, the digest template, and API types, used by both the Worker and the dashboard |
| `src/` | React + Kumo dashboard: pages, components, API client, and fixtures (development only) |
| `migrations/` | D1 schema |
| `public/_headers` | Security headers for static files |
| `docs/diagrams/`, `scripts/render-pdf.mjs` | The diagrams in this document, and the script that makes its PDF |

## 10. Failure modes and limits

| If this fails | What happens | Where you see it |
| --- | --- | --- |
| A scanning token is invalid, expired, or missing a permission | That source is Failing or Partly failing. Its credentials are marked "not refreshed". After 2 scans in a row, a "Source failing" alert goes out. | Sources page, sidebar count, alert digest |
| The Cloudflare API rate-limits or errors | Each call is retried up to 4 times; then that resource is recorded as failed | Scan errors dialog on Sources |
| Email or a webhook fails | The delivery is marked failed and retried at every scan for 7 days | Alert history, Notifications "Last delivery" |
| No channel is turned on | Alerts wait as Pending; after 7 days they're marked "No channel was on" | "Alerts are off" banner |
| Scheduled scans stop | After 13 hours without a successful scan, the dashboard says the data is stale | Banner on Credentials and Sources |
| A scan dies partway | Its heartbeat stops; after 30 s it shows as Interrupted and the next scan can start. Pending deliveries are retried. | Sources, Recent scans |
| Access signing keys can't be fetched | Sign-in fails closed (`401`) | Workers Logs `authn_failed` |
| D1 is unavailable | API requests return `500`; the scan is marked failed | Workers Logs `api_unhandled_error`, `scan_failed` |
| `CHANNEL_SECRET_KEY` changes | Webhook secrets and dashboard user tokens can't be decrypted; those sources are Failing with "The stored token can't be decrypted" | Sources page; re-enter channel secrets and replace the tokens |
| A deploy breaks something | Depends on the bug: API errors, failed scans, or wrong alerts | Workers Logs; roll back to the previous version (RUNBOOK 7.5) |

Rolling back the Worker fixes problems in the code. It doesn't undo data the bad version wrote (restore D1 with Time
Travel, RUNBOOK 7.3), changed secrets, or changes to the domain, Cron Trigger, or bindings. Migrations so far only add
tables and columns, so older code runs against a newer schema.

| Limit | Value |
| --- | --- |
| Scans at once | 1 |
| Scan duration | Usually under 15 s for 2 accounts and 28 zones |
| Sources read at once | 6 |
| User tokens added on Sources | 200 |
| Cloudflare API calls | 20 s timeout, up to 4 tries, 4 zones read at a time |
| Token usage and OAuth sign-ins per scan | Up to 25,000 audit log events per account, API token and OAuth requests together. A sync that reaches the limit stops at the last whole hour it read, and the next scan continues from there. An hour with more than 25,000 events on its own keeps only the events read |
| Credentials in the list | 5,000 |
| Channels | 20, with up to 20 recipients per email channel |
| Webhook calls | 10 s timeout; any `2xx` counts as delivered |
| Mutes | Up to 1 year |
