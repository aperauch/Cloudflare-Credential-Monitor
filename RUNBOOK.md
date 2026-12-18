# Runbook

A guide for the people who run the credential expiry monitor. It explains how the app works, how to deploy it to a
new Cloudflare account, and how to do each admin task. For the design and diagrams, see
[ARCHITECTURE.md](ARCHITECTURE.md). For developer commands, see [README.md](README.md).

*Last updated 2026-12-17. Values in angle brackets, like `<database ID>`, are placeholders for your own.*

**Contents**

1. [How the app works](#1-how-the-app-works)
2. [Deploy to a new Cloudflare account](#2-deploy-to-a-new-cloudflare-account)
3. [Admin tasks in the web app](#3-admin-tasks-in-the-web-app)
4. [Tasks that need a deploy](#4-tasks-that-need-a-deploy)
5. [Routine checks](#5-routine-checks)
6. [Troubleshooting](#6-troubleshooting)
7. [Logs, data, and emergency stops](#7-logs-data-and-emergency-stops)
8. [Reference](#8-reference)

**Find your task**

| I want to… | Where | Section |
| --- | --- | --- |
| Let someone sign in | Zero Trust dashboard | [3.1](#31-let-someone-use-the-app) |
| Make someone an admin, or remove one | Web app: Admins | [3.2](#32-add-or-remove-an-admin) |
| Send alerts to email addresses | Web app: Notifications (plus a deploy for new addresses) | [3.3](#33-set-up-email-alerts), [4.4](#44-allow-a-new-email-recipient) |
| Send alerts to a SIEM, chat, or ticketing tool | Web app: Notifications | [3.4](#34-set-up-webhook-alerts) |
| Send email from our Microsoft 365 tenant | Web app: Notifications, plus Entra and Exchange Online | [3.11](#311-send-email-through-microsoft-365) |
| Change how early alerts go out | Web app: Notifications | [3.6](#36-change-when-alerts-are-sent) |
| Stop alerts for one credential | Web app: the credential's page | [3.7](#37-mute-alerts-for-a-credential) |
| See why an alert didn't arrive | Web app: Alert history | [3.9](#39-find-and-retry-failed-alerts) |
| See who uses the cf CLI, Wrangler, or MCP servers | Web app: OAuth | [3.12](#312-review-oauth-sign-ins) |
| Scan another account | `npm run setup`, or `deployment.json` and a deploy | [4.1](#41-add-an-account-to-scan) |
| Replace an expiring scanning token | Terminal | [4.3](#43-replace-a-scanning-token) |
| Stop scanning an account | `deployment.json` and a deploy | [4.9](#49-stop-scanning-an-account) |
| Stop all alerts right now | Web app: Notifications | [7.4](#74-emergency-stops) |
| Undo a deploy that broke something | Terminal | [7.5](#75-roll-back-a-deploy) |
| Remove the app from an account | Terminal: `npm run teardown` | [4.10](#410-take-the-app-down) |

---

## 1. How the app works

![Architecture overview](docs/diagrams/01-architecture-overview.svg)

**What it does.** Every 6 hours (00:00, 06:00, 12:00, and 18:00 UTC) the monitor reads every credential that can
expire in the Cloudflare accounts it watches:

- API tokens and Access service tokens
- Edge, custom, and origin certificates
- Client and mTLS certificates, Access mTLS root CAs, and Gateway certificates

It stores what it finds and emails or posts an alert when something is close to expiring, has expired, or needs
attention. It only reads. It can't change anything in those accounts.

It also tracks **OAuth**, on its own page:

- **OAuth sign-ins to the Cloudflare API:** who signs in with `npx cf auth login`, `wrangler login`, or an MCP server,
  through the OAuth authorizations Cloudflare manages on each person's profile. They're read from each account's
  audit logs, with each person's clients, accounts, IP addresses, and what they changed.
- **Access applications with managed OAuth**, a separate feature that lets CLIs and AI agents sign in to an Access
  application: how long each application lets those sign-ins last, flagging settings longer than Cloudflare
  recommends.

Cloudflare doesn't list either kind of sign-in or say when it ends, so neither is a credential and neither sends
alerts.

**Who can use it.**

- Only people allowed by the Cloudflare Access policy can open the dashboard.
- **Admins** can change notification channels, alert thresholds, mutes, and the admin list.
- **Viewers** (everyone else who can sign in) can see everything and run a scan.
- Your role is shown under your email at the bottom of the sidebar.

**Words used in the app.**

| Term | Meaning |
| --- | --- |
| Source | A read-only API token that the monitor scans with. An *account* source reads one account; a *user* source reads one person's own API tokens. |
| Scan | One pass over every source. Scheduled every 6 hours; anyone can also select **Scan now**. |
| Needs action | Credentials that need attention, have expired, or are expiring within their thresholds (muted ones are left out) |
| Threshold | How many days before expiry to alert, for example 30, 14, 7, and 1 days |
| Channel | Where alerts go: an email address list or a webhook URL |
| Digest | The one message per channel per scan that lists every new alert |
| Mute | Stops alerts for one credential that you expect to expire |

**Pages** (sidebar):

| Page | What it's for |
| --- | --- |
| Overview | Totals, what to act on, what expires next, and activity over a time range |
| All credentials | Every credential with filters and tabs (Needs action, No expiry, Muted, All). Under it are pages for each credential type. |
| Alert history | Every alert and whether it reached each channel |
| OAuth | Who signs in to the Cloudflare API with OAuth, and Access applications with managed OAuth |
| Sources | Each scanning token, what it can read, and recent scans |
| Notifications | Channels, how email is sent (Cloudflare Email Service or Microsoft 365), and alert thresholds |
| Admins | Who's an admin, and who has signed in |

---

## 2. Deploy to a new Cloudflare account

![Deployment steps](docs/diagrams/07-deployment.svg)

Plan about 20 minutes, plus the Microsoft 365 setup (3.11) if email goes out that way. `npm run setup` asks a few
questions, creates what's missing in the account, saves the answers in `deployment.json`, and deploys. It creates
Access and the database before the first deploy, so the dashboard is never reachable without sign-in. It's safe to run
again: it reuses what it finds, so a run that stops can be finished by running it again.

### 2.1 Before you start

- [ ] The account is on the **Workers Paid** plan. Scans need the longer CPU limit, and the free plan only emails verified addresses.
- [ ] A **zone** (domain) is active on the account. The dashboard gets a hostname on it, such as `notifier.example.gov`, that has **no DNS record yet**: Cloudflare can't attach a Worker to a hostname that already has one. Setup checks this.
- [ ] The account has a **Zero Trust organization** (a team domain like `<team>.cloudflareaccess.com`) with your identity provider set up. The Access application setup creates accepts every login method set up there.
- [ ] Decide how email goes out: **Cloudflare Email Service** (onboard the sending domain first, 2.3) or a mailbox in your organization's **Microsoft 365** tenant (set up in the web app after the deploy, 3.11). Use Microsoft 365 if your mail domain is on it and you'd rather not onboard a sending domain to Email Service, for example because of a strict DMARC policy or compliance scope. For Microsoft 365 you'll need an Entra admin (app registration) and an Exchange admin (sending rights).
- [ ] You can edit Workers, D1, DNS, Access, and Email Service in the account. A Super Administrator can.
- [ ] On your computer: Node.js 22.18 or later, and npm.
- [ ] Decide:
  - who the permanent admins are
  - who else can sign in (email addresses, or `@domain` for everyone at a domain)
  - who gets the first alert email
  - which accounts to scan (their account IDs)

### 2.2 Get the code

1. Get the code: clone your copy of the repository, or unpack the archive. It contains no secrets, local state, or
   `deployment.json`. To copy an existing folder instead, leave out local state, secrets, and the other deployment's
   settings:

   ```sh
   rsync -a --exclude node_modules --exclude .cloudflare --exclude .dev.vars --exclude '*.har' \
     --exclude 'deployment.json*' <old folder>/ <new folder>/
   ```

   `.dev.vars` holds the old deployment's local secrets. Never copy or share `.har` files: they can contain dashboard
   session data. `deployment.json` describes the old deployment; setup writes a new one.
2. In the new folder, run `npm install`.

### 2.3 Set up the email sender (Email Service only)

Skip this step if you'll send through Microsoft 365 (3.11).

1. In the Cloudflare dashboard, go to **Compute > Email Service > Email Sending**.
2. Select **Onboard Domain** and choose the domain you'll send from (for example `example.gov`, or a subdomain).
3. Let Cloudflare add the DNS records (SPF, DKIM, and MX on a `cf-bounce` name), and wait until the domain shows as ready.

Alerts can only come from an address on an onboarded domain.

### 2.4 Create the scanning tokens

Each account to scan needs a read-only account API token. Setup can only create them when it runs with an API token
that has **Account API Tokens Write**; a `cf` sign-in can't. So create them first:

1. In the account to scan, go to **Manage Account > Account API Tokens > Create Token > Custom token**.
2. Give it every read permission in the [permissions table](#41-add-an-account-to-scan), the optional ones too, and an
   expiry date (1 year). The monitor reminds you before it expires.
3. Copy the token value. Setup asks you to paste it; it isn't shown on screen, and setup checks it with Cloudflare.

### 2.5 Sign in and run setup

```sh
npx cf auth login     # opens the browser; approve access to the account
npm run setup
```

If your shell exports `CLOUDFLARE_API_TOKEN` (or the older `CF_API_TOKEN`), `cf` uses that token instead of your
sign-in. Unset both for this terminal (`unset CLOUDFLARE_API_TOKEN CF_API_TOKEN`), or make sure that token can edit
everything in 2.1.

Setup asks:

| Question | Notes |
| --- | --- |
| Is the account in the FedRAMP High environment? | Answer yes only for an account there. |
| Which account | Only if your sign-in can see more than one. `CLOUDFLARE_ACCOUNT_ID` is only the default answer. |
| Dashboard hostname | On a zone in the account, with no DNS record. |
| Admin emails | The permanent admins. They can't be removed in the web app, so there's always at least one. |
| Who else can sign in | Emails or `@domains`, or `-` for nobody else. Only asked when setup creates the Access application: if one already covers the hostname, setup keeps it and its policies. |
| Where alert emails go first | The first scan creates the "Alert email" channel for this address. |
| How email is sent | Microsoft 365, or Email Service with the sender address and every address alerts may go to. |
| Account IDs to scan | Each one gets a Worker secret named after the account, such as `SCAN_TOKEN_NIST_PRODUCTION`. |

It shows a summary and asks before changing anything. Then it:

1. Creates the Access application ("Credential expiry monitor", 24-hour sessions) with an Allow policy for the admins
   and the people you named, or keeps the existing application.
2. Creates the D1 database `credential-expiry-monitor`, or reuses it by name.
3. Saves `deployment.json`.
4. Generates the encryption key `CHANNEL_SECRET_KEY` (kept if the Worker already has one, so stored secrets stay
   readable), and asks for each scanning token. Press Enter without a token to skip one: that source then shows as
   failing on Sources until you set it (4.3).
5. Applies the database migrations (it asks you to confirm), and deploys: the Worker, the dashboard, the secrets, the
   custom domain (DNS record and certificate), and the Cron Trigger.
6. Waits until the hostname sends visitors to Access to sign in.

If a step fails, the message says what to fix. Then run `npm run setup` again; it picks up where it stopped. Common
ones: the hostname already has a DNS record, the account has no Zero Trust organization yet, or Cloudflare didn't
accept a pasted token.

Keep `deployment.json` with the code, for example in your repository. It has no secrets: tokens and keys are Worker
secrets. In CI, or without a browser, run `npm run setup -- --yes` with `CLOUDFLARE_API_TOKEN` set: it takes every
answer from `deployment.json`, and reads each scanning token it can't create from an environment variable named like
its secret (`SCAN_TOKEN_PROD=… npm run setup -- --yes`).

### 2.6 Check that it works

1. Open `https://<your hostname>`. You should see the Access login, then the dashboard. A computer that looked the
   hostname up before the deploy can take up to 30 minutes to find it.
2. At the bottom of the sidebar, your role should say **Admin**. If it says Viewer, your email isn't in `admins` in `deployment.json`.
3. Go to **Sources** and select **Scan now**. When it finishes, every source should be **OK**, and credentials appear under **All credentials**. If a source is Partly failing, it lists which permission to add.
4. Go to **Notifications**. For Microsoft 365, set up **Email delivery** first (3.11). The "Alert email" channel is there. Open its **⋯** menu, select **Send test**, and check that the email arrives.
5. In the dashboard, go to **Workers & Pages > cf-token-expiration-notifier > Observability**. You should see `api_request` and `scan_finished` events.

**Expect a large first digest.** The first scan alerts on every credential that's already expired or within a
threshold. Work through **Needs action**, and mute the ones that are meant to expire (3.7).

### 2.7 `deployment.json`

`cloudflare.config.ts` builds the Worker's settings from this file, so nobody edits TypeScript to deploy. Setup
writes it, and you can edit it by hand; `npm run deploy` checks every field and lists what's wrong.

| Field | What it is |
| --- | --- |
| `accountId`, `complianceRegion` | The account the monitor runs in, and `fedramp-high` for an account in that environment (otherwise `public`) |
| `workerName` | The Worker's name. Keep `cf-token-expiration-notifier`: the commands the dashboard shows use it. |
| `hostname` | The dashboard's hostname |
| `database` | The D1 database's `name` and `id` |
| `access` | The team domain and the application's audience tag, which the Worker checks on every request. `appId` and `policyId` are only there when setup created them, so `npm run teardown` can delete them. |
| `admins` | The permanent admins |
| `alertRecipient` | The first scan's "Alert email" channel |
| `email` | `{ "provider": "microsoft365" }`, or `"cloudflare"` with `from`, `fromName`, and `allowedRecipients` |
| `sources` | The accounts to scan: `id`, `kind` (`account` or `user`), `label`, `accountId`, and `secret` (the Worker secret with its token). `tokenId` marks a token setup created. |

If your shell exports `CLOUDFLARE_ACCOUNT_ID`, plain `npx cf …` commands in the project folder use that account instead
of `accountId`. `npm run setup`, `deploy`, and `teardown` always use `accountId`.

### 2.8 Deploy changes later

| Change | Do this |
| --- | --- |
| A setting in `deployment.json` | Edit it and run `npm run deploy`, or run `npm run setup` again (it deploys) |
| A new version of the code | Copy it in, keeping your `deployment.json`, then `npm install` and `npm run deploy` |
| A new file in `migrations/` | `npm run deploy` applies it before deploying |
| A new or changed secret | `npx wrangler secret put <NAME> --name cf-token-expiration-notifier` (no deploy needed for a changed value) |

`npm run deploy` type-checks, applies new migrations, and deploys to the account in `deployment.json`. To see what a
deploy would do without changing anything, run `npm run deploy -- --dry-run`.

---

## 3. Admin tasks in the web app

These need the **Admin** role. Viewers see the same pages without the buttons.

### 3.1 Let someone use the app

Access decides who can open the app, so this is done in Zero Trust, not in the app:

1. Go to **Zero Trust > Access controls > Applications**, edit the app, and open its Allow policy (or the reusable policy it uses).
2. Add the person's email (or add them to the identity provider group the policy uses). Save.

They're a **viewer** when they first sign in. To make them an admin, see 3.2.

### 3.2 Add or remove an admin

1. Go to **Admins**.
2. Make someone an admin:
   - **Someone who has signed in before:** find them under "Viewers who've signed in" and select **Make admin**.
   - **Someone new:** select **Add admin**, enter their email, and confirm. They still need to be allowed by the Access policy (3.1).
3. To take admin rights away, select **Remove admin** on their row and confirm. They keep view access.

You can't remove yourself or anyone listed in `admins` in `deployment.json`; change those there (4.5). Every change is
recorded in the audit log.

### 3.3 Set up email alerts

1. Go to **Notifications** and select **Add channel**.
2. Fill in the form:
   1. **Type:** select **Email**.
   2. **Name:** for example "Security team".
   3. **Recipients:** type each address and press Enter, up to 20.
3. Select **Send test** and check that the test email arrives.
4. Leave the channel **On** and select **Save channel**.

With Cloudflare Email Service, every recipient must be in the allowlist (`email.allowedRecipients` in
`deployment.json`). Otherwise the test fails with `E_RECIPIENT_NOT_ALLOWED`. To add one, see 4.4. Microsoft 365 has no such list: any address your tenant can mail works.

### 3.4 Set up webhook alerts

Use a webhook to send alerts to a SIEM, chat tool, or ticketing system.

1. Go to **Notifications** and select **Add channel**.
2. Fill in the form:
   1. **Type:** select **Webhook**.
   2. **Name:** for example "Splunk".
   3. **URL:** the receiver's URL. It must start with `https://` and use a public hostname: not an IP address, an internal name such as `.local` or `.internal`, or a URL with a user name and password in it. Ports are allowed, such as `:8088`.
3. Optional, under **Authentication**:
   - **Header name** and **Header value:** a header the receiver expects, such as `Authorization` with `Splunk <token>` or `Bearer <token>`.
   - **Signing secret:** any long random string. Each request then carries `X-Signature-256: sha256=<HMAC-SHA256 of the body>`, so the receiver can check that it came from the monitor.
4. Select **Send test**. A `2xx` answer means it worked; otherwise the error is shown, for example "HTTP 401 Unauthorized".
5. Select **Save channel**.

After saving, the app shows only the URL's host. The URL, header value, and signing secret are stored encrypted and
can't be read back. When you edit the channel, use **Replace** to change them. If you move the URL to another host,
enter the header value and signing secret again.

**What the receiver gets:**

- A `POST` with `Content-Type: application/json` and `User-Agent: credential-expiry-monitor/1`.
- The body is `{"type": "credential_expiry.digest", "version": 1, "counts": {...}, "alerts": [...]}`, or `credential_expiry.test` for tests. Spec section 5.10 has a full example.
- For Splunk HEC, point the channel at the raw endpoint, `/services/collector/raw`.

**Checking the signature on the receiver** (compare against the raw request body):

```js
// Node.js
import { createHmac, timingSafeEqual } from "node:crypto";
const expected = Buffer.from("sha256=" + createHmac("sha256", SIGNING_SECRET).update(rawBody).digest("hex"));
const received = Buffer.from(request.headers["x-signature-256"] ?? "");
const valid = expected.length === received.length && timingSafeEqual(expected, received);
```

```python
# Python
import hashlib, hmac
expected = "sha256=" + hmac.new(SIGNING_SECRET.encode(), raw_body, hashlib.sha256).hexdigest()
valid = hmac.compare_digest(expected, request.headers.get("X-Signature-256", ""))
```

### 3.5 Change, test, pause, or delete a channel

On **Notifications**, open the channel's **⋯** menu:

- **Send test:** sends a test message now and shows the result.
- **Edit:** change the name, recipients, URL, or authentication.
- **Turn off** or **Turn on:** a channel that's off gets no alerts. If every channel is off, alerts wait, and the dashboard shows "Alerts are off".
- **Delete:** removes the channel. Its delivery history stays in Alert history, marked "(deleted)".

There can be up to 20 channels. The **Last delivery** column shows each channel's latest result.

### 3.6 Change when alerts are sent

1. Go to **Notifications**. The thresholds table has one row per credential group:
   - API tokens (account and user)
   - Access service tokens
   - Edge certificates (Cloudflare-managed)
   - Custom certificates
   - Origin certificates
   - Client and mTLS certificates
   - Access mTLS root CAs
   - Gateway certificates
2. Select the days before expiry to alert at: 90, 60, 30, 14, 7, 3, or 1. Each group needs at least one.
3. Turn **Alert when a source has errors 2 scans in a row** on or off. It's on by default, and it's how you hear that the monitor itself has a blind spot.
4. Select **Save thresholds**. The next scan uses them.

Good to know:

- Expiry alerts and "Needs attention" alerts, such as a leaked service token or a failing certificate renewal, are always sent.
- Cloudflare renews edge certificates itself, so their thresholds only apply inside Cloudflare's renewal window, and they always alert at 1 day.
- When several thresholds come due in the same scan, only the smallest one is sent.

### 3.7 Mute alerts for a credential

Mute a credential when you expect it to expire, for example a token you're about to delete:

1. Open the credential, from any list or from a link in an alert email.
2. Select **Mute**.
3. Choose a reason: It's meant to expire, No longer used, Renewal is already planned, Approved exception (for credentials with no expiry), or Other (needs a note).
4. Choose when the mute ends: when it's renewed or deleted, in 7, 30, or 90 days, or on a specific date within a year.
5. Select **Mute alerts**.

The mute ends on its own when the credential gets a new expiry date or the end date passes. To end it early, open the
credential and select **Unmute**. Muting doesn't stop leak report alerts.

### 3.8 Run a scan now

- **Full scan:** select **Scan all now** on Overview or All credentials, or **Scan now** on Sources or OAuth.
- **One credential type:** select **Scan now** on that type's page, such as Edge certificates. It's faster.

Only one scan runs at a time. If you see "A scan is already running", wait for it to finish. A full scan usually takes
under 15 seconds. Anyone signed in can run a scan.

### 3.9 Find and retry failed alerts

1. Go to **Alert history**. The sidebar count shows how many alerts have failed deliveries.
2. Filter by **Status: Failed** or by channel. Each row shows the error per channel, such as "HTTP 401 Unauthorized" or "Timed out after 10 s".
3. Fix the cause, for example the channel's URL or header in **Notifications**, then **Send test**.
4. Back on **Alert history**, select **Retry failed deliveries**.

Failed deliveries are also retried automatically at every scan for 7 days. After that they show "Gave up after 7 days".

### 3.10 Act on an alert

1. Select **View in dashboard** in the email, or open **All credentials**. The **Needs action** tab is the to-do list.
2. On the credential page, **Open in Cloudflare** goes to the right dashboard page to renew or replace it. The page also shows how to renew it, and for API tokens, who used it recently and from where.
3. Renew or replace the credential in Cloudflare. The next scan picks up the new expiry date and the alert cycle starts over. Select **Scan now** to see it right away.

### 3.11 Send email through Microsoft 365

Email channels can send from a mailbox in your organization's Microsoft 365 tenant instead of Cloudflare Email
Service, using Microsoft Graph. Your own SPF, DKIM, DMARC, and mail retention then apply, and no deploy is needed
(decision 58). You'll need an Entra admin for steps 2–3 and an Exchange admin for step 4. The dialog on Notifications
shows the same steps, with your IDs filled in.

1. **Sender mailbox.** In the Exchange admin center, go to **Recipients > Mailboxes > Add a shared mailbox**, for
   example `credential-alerts@<your domain>`. Shared mailboxes don't need a license. Its display name is the name
   people see on alert emails.
2. **App registration.** In the [Microsoft Entra admin center](https://entra.microsoft.com), go to
   **App registrations > New registration**. Name it "Credential expiry monitor", choose single tenant, and leave the
   redirect URI empty. Note the **Application (client) ID** and **Directory (tenant) ID**.
3. **Client secret.** In the app, go to **Certificates & secrets > New client secret**. Copy its **Value** (not the
   Secret ID) and note when it expires (at most 2 years).
4. **Let the app send only as that mailbox.** Don't add **Mail.Send** under **API permissions**: that lets the app
   send as anyone in the organization. Instead, an Exchange admin uses RBAC for Applications in Exchange Online
   PowerShell. Use the **Object ID** from **Enterprise applications** (not App registrations):

   ```powershell
   Connect-ExchangeOnline
   New-ServicePrincipal -AppId <client ID> -ObjectId <enterprise application object ID> -DisplayName "Credential expiry monitor"
   New-ManagementScope -Name "Credential expiry monitor sender" -RecipientRestrictionFilter "PrimarySmtpAddress -eq '<sender mailbox>'"
   New-ManagementRoleAssignment -App <client ID> -Role "Application Mail.Send" -CustomResourceScope "Credential expiry monitor sender"
   Test-ServicePrincipalAuthorization -Identity <client ID> -Resource <sender mailbox>
   ```

   The last command should show `InScope` True. A new assignment can take up to 2 hours to apply.
5. **Recommended: keep its mail inside the organization.** Microsoft 365 has no recipient allowlist for apps (Email
   Service has `allowedDestinationAddresses`), so an admin account misused here could email anyone from your
   mailbox. In the Exchange admin center, go to **Mail flow > Rules** and add a rule: *the sender is* the sender
   mailbox and *the recipient is located* outside the organization → *reject the message* with an explanation.
6. **In the web app**, go to **Notifications > Email delivery** and select **Change**. Choose **Microsoft 365** and
   the cloud: **Global or GCC** for commercial and GCC tenants (`login.microsoftonline.com`), **GCC High** or **DoD**
   for those (`login.microsoftonline.us`). Enter the tenant ID, client ID, client secret, sender mailbox, and,
   optionally, when the secret expires.
7. Select **Send test**. It goes to your own email. When it arrives, select **Save**. Saving checks the tenant, app,
   and secret with Microsoft, so a typo can't be saved.

Good to know:

- The client secret is stored encrypted in D1 and can't be read back. To change only the secret, select **Change**,
  then **Replace**. Changing the tenant, app, or cloud asks for the secret again.
- If you entered the expiry date, Notifications warns 30 days before. Before it expires, create a new secret in Entra
  (3), paste it here, then delete the old one in Entra.
- To switch back to Cloudflare Email Service, choose it in the same dialog. The Microsoft 365 settings are kept, so
  switching back needs nothing re-entered. Cloudflare is only offered when `deployment.json` sets it up (`email.provider` `cloudflare`, 4.6).
- If your tenant has Conditional Access policies for workload identities, allow this app to sign in from Cloudflare's
  network, or exclude it. Otherwise saving fails with AADSTS53003.
- Emails sent this way aren't saved to the mailbox's Sent Items. Microsoft 365 gets the HTML version of each digest.
- Changing only the sender mailbox keeps the stored secret. Give the app sending rights for the new mailbox first
  (step 4, with a scope for that address), then send a test.
- Each admin can send 20 tests per 10 minutes (channel tests and email delivery tests together).
- The expiry date is required with each new client secret, so this page can warn before it expires.
- To delete the saved Microsoft 365 settings and secret (for example when you stop using it), select **Remove
  Microsoft 365 settings** under **Notifications > Email delivery** and confirm. Email moves to Cloudflare Email
  Service if the Worker can send through it; otherwise email stops until Microsoft 365 is set up again. Then delete
  the client secret (or the whole app registration) in Entra.

### 3.12 Review OAuth sign-ins

People sign in to the Cloudflare API with OAuth when they run `npx cf auth login` or `wrangler login`, or connect an
MCP server. Cloudflare doesn't list those sign-ins or when they end, but each account's audit logs record every
request made with one (decision 63). The account sources need **Account Settings Read**, the same permission token
usage uses.

1. Go to **OAuth**. Under **Cloudflare API sign-ins**, each person who used OAuth in the last 7 days is a row, most
   recently seen first: when they were last seen, their clients (for example cf CLI 1.1.0 or Wrangler 4.130.0), the
   accounts, the IP addresses and their network, and how many requests, changes, and failed requests they made.
   **View changes** opens their newest changes, with the time, account, client, and IP address of each. The
   Overview's **OAuth users** card counts the people for its time range.
2. Check that each person should have access, and that the changes and IP addresses look expected. "Changes" are
   what the audit logs record as create, update, or delete; Cloudflare logs D1 queries as create too.
3. To end someone's sign-in, they revoke it themselves in Cloudflare under **My Profile > Access management > Manage
   OAuth authorizations** (the page links there). To stop someone signing in at all, remove them from the account in
   **Manage Account > Members**. To block third-party OAuth apps for the whole account, use **Members > Settings >
   Public OAuth App access**.

The page updates with each full scan; select **Scan now** to refresh it. Under the sign-ins, **Access applications
with managed OAuth** lists Access applications that issue OAuth tokens; section 5 has the monthly check.

---

## 4. Tasks that need a deploy

These change `deployment.json` (2.7) or Worker secrets. They need deploy access to the Worker; the web app can't do
them.

### 4.1 Add an account to scan

1. In the account to scan, create a **custom account API token** (**Manage Account > Account API Tokens**) with an expiry date and these **read** permissions:

   | Permission | Needed for |
   | --- | --- |
   | Account API Tokens Read | Account API tokens (required) |
   | Access: Service Tokens Read | Access service tokens (required) |
   | Zone Read, all zones | Listing zones (required) |
   | SSL and Certificates Read, all zones | Edge, custom, custom hostname, origin, AOP, and API Shield client certificates (required) |
   | Account Settings Read | Token usage (who calls each token, from where), OAuth sign-ins (3.12), and user-token coverage (optional) |
   | Account: SSL and Certificates Read | Account mTLS certificates (optional) |
   | Access: Mutual TLS Certificates Read | Access mTLS root CAs (optional) |
   | Zero Trust Read | Gateway certificates, and the managed OAuth settings of Access applications (optional) |
   | Access: Apps and Policies Read | Only the managed OAuth settings, if you'd rather not grant Zero Trust Read (optional) |

   Without an optional permission, those credentials are skipped, and Sources says which permission to add.
2. The easiest way to add it: run `npm run setup` again and add the account ID under "Account IDs to scan". Setup asks
   for the token, stores it, and deploys. Then skip to step 5.
3. Or by hand: store the token as a Worker secret, choosing a name:

   ```sh
   npx wrangler secret put SCAN_TOKEN_STAGING --name cf-token-expiration-notifier
   ```

4. Add an entry to `sources` in `deployment.json`, then run `npm run deploy`. The secret must be set first: a deploy
   fails when a source's secret has no value.

   ```json
   { "id": "staging", "kind": "account", "label": "Staging", "accountId": "<account ID>", "secret": "SCAN_TOKEN_STAGING" }
   ```

5. Select **Scan now** on **Sources** and check that the new source is **OK**.

The **Add source** button on Sources shows the same steps with copyable commands.

### 4.2 Add someone's user API tokens

Cloudflare only shows a user's API tokens to that user, so each person adds their own token. No CLI or deploy is
needed (decision 56):

1. The person opens **Sources** and selects **Add your user API token** (admins: **Add source** > **User**).
2. The dialog walks them through creating the token in the Cloudflare dashboard: **My Profile > API Tokens** >
   **Create token** > **Start from scratch** > **Start with a User policy**, then **API Tokens: Read** and
   **User Details: Read**, an expiry (1 year), **Continue to summary** > **Create token**. Tokens that never expire
   are refused, so the monitor can remind people to replace them.
3. They paste the token and select **Add token**. The Worker checks it with Cloudflare and stores it encrypted in D1.
   If something's wrong (for example the token can't read API tokens), the message says what to change in the token's
   User policy. Editing a token keeps its value, so they paste the same token again.
4. A scan of user API tokens starts. Their row shows its result.

Viewers can only add their own token (their Cloudflare email must match their sign-in email). Admins can add a token
for someone else. Sources shows which account members aren't covered yet, and which user tokens were used in the
monitored accounts without being monitored.

A user token can still be added the old way (a `sources` entry in `deployment.json` with `"kind": "user"` and a
Worker secret, 4.1 steps 3–4), but there's no reason to anymore.

To stop monitoring someone's dashboard token, the owner or an admin selects **Remove** on its row. Its credentials
are retired at once. The token itself stays in Cloudflare until its owner deletes it.

### 4.3 Replace a scanning token

The monitor lists its own scanning tokens and alerts before they expire. To replace one:

1. Create a new token with the same permissions (4.1).
2. Run `npx wrangler secret put SCAN_TOKEN_<NAME> --name cf-token-expiration-notifier` and paste the new value. No deploy is needed.
3. Select **Scan now** and check that the source is **OK**.
4. Delete the old token in Cloudflare.

If a source only lacks a permission, edit the existing token's permissions in Cloudflare instead. The value doesn't
change, so the secret doesn't either.

For a user token added on Sources, select **Replace token** on its row and paste the new token instead of running
Wrangler. Only its owner or an admin can do that.

### 4.4 Allow a new email recipient

Only for Cloudflare Email Service. With Microsoft 365 (3.11), add the address to a channel; no deploy is needed.

1. Add the address to `email.allowedRecipients` in `deployment.json`.
2. Run `npm run deploy`.
3. Add the address to a channel (3.3) and select **Send test**.

### 4.5 Change the permanent admins

Edit `admins` in `deployment.json` and run `npm run deploy`. Make sure they're also allowed by the Access policy
(3.1): setup only adds the admins to the policy it creates, when it creates it.

### 4.6 Change the sender address

With Microsoft 365, change the sender mailbox on **Notifications > Email delivery** (no deploy), and give the app
sending rights for the new mailbox first (3.11, step 4). With Cloudflare Email Service:

1. Onboard the new domain in Email Sending (2.3).
2. Update `email.from` in `deployment.json` (and `email.fromName` for the display name). To move from Microsoft 365
   to Email Service, set `email` to `{ "provider": "cloudflare", "from": "<alerts@example.gov>", "allowedRecipients":
   ["<security@example.gov>"] }`.
3. Run `npm run deploy`, then send a test from Notifications.

### 4.7 Replace the encryption key (`CHANNEL_SECRET_KEY`)

Only do this if the key may have leaked. Webhook URLs, header values, signing secrets, user tokens added on Sources,
and the Microsoft 365 client secret that were encrypted with the old key become unreadable.

1. Run `node -p "require('node:crypto').randomBytes(32).toString('base64')"` to make a new key, then
   `npx wrangler secret put CHANNEL_SECRET_KEY --name cf-token-expiration-notifier` and paste it.
2. On **Notifications**, edit each webhook channel and enter its URL, header value, and signing secret again.
3. Select **Send test** on each one.
4. On **Sources**, every dashboard user token now shows "The stored token can't be decrypted". Ask each owner to
   select **Replace token** and paste their token again (or a new one).
5. If email goes through Microsoft 365, select **Change** under **Notifications > Email delivery**, then **Replace**,
   and paste the client secret again (or a new one from Entra). Then select **Send test email**.

### 4.8 Change the scan schedule

The 6-hour schedule is also built into the code: the "Next scan" time, and the stale-data warning after 13 hours.
Changing it is a developer task:

1. Update the trigger in `cloudflare.config.ts`.
2. Update `SCAN_CRON` and `nextCronSlot()` in `shared/credentials.ts`.
3. Update `STALE_AFTER_MS` in `worker/lib.ts`.
4. Deploy.

### 4.9 Stop scanning an account

1. In `deployment.json`, remove the source from `sources`, then run `npm run deploy`.
2. Delete its secret:

   ```sh
   npx wrangler secret delete SCAN_TOKEN_<NAME> --name cf-token-expiration-notifier
   ```

3. Select **Scan now** on **Sources**, or wait for the next scheduled scan. The full scan retires the source's
   credentials:
   - They show as Removed, with "This credential isn't monitored anymore", and stop alerting.
   - They're deleted after 30 days.
   - The audit log records `source.retire`.
   - If you add the source back later, its next scan restores them.
4. Delete the scanning token in the account it read.

### 4.10 Take the app down

1. Query anything you want to keep from D1 (section 7.2). Deleting the database deletes its data.
2. Run:

   ```sh
   npm run teardown
   ```

   It lists what it will delete and asks you to type the hostname. Then it deletes the Worker (with its custom domain,
   DNS record, Cron Trigger, and secrets), the D1 database, and the Access application, policy, and scanning tokens
   that setup created. Something already gone counts as done, so you can run it again after a failure.
3. Delete what setup didn't create: an Access application set up by hand, scanning tokens created by hand (in each
   scanned account), and the user tokens people added (their owners delete those).
4. If nothing else sends from it, remove the domain from Email Sending. With Microsoft 365, delete the app
   registration in Entra and its Exchange role assignment, scope, and service principal.

---

## 5. Routine checks

**Weekly (about 5 minutes):**

- [ ] **Overview:** Needs action is empty, or each item has someone working on it.
- [ ] **Sources:** every source is **OK**, and the last scan is recent (no "Data is {n} hours old" banner). Check "Tokens in the audit logs that aren't monitored" and ask those owners to add their token.
- [ ] **OAuth:** everyone under "Cloudflare API sign-ins" should have access, and their recent changes look expected (3.12).
- [ ] **Alert history:** the sidebar shows no failed deliveries. If it does, see 3.9.

**Monthly:**

- [ ] **Admins:** remove admin rights from people who no longer need them, and compare with the Access policy.
- [ ] **Muted** tab on All credentials: end mutes that no longer apply.
- [ ] **Scanning tokens:** the monitor's own tokens show on Sources. Replace any that expire within 30 days (4.3).
- [ ] **Channels:** check **Last delivery** on Notifications, and select **Send test** on any channel that hasn't delivered lately.
- [ ] **Managed OAuth:** under "Access applications with managed OAuth" on **OAuth**, no application is marked
  **Longer than recommended**. To fix one, select **Edit in Cloudflare** on its row and, under **Advanced settings >
  Managed OAuth**, set a grant session duration of 2 weeks or less and an access token lifetime of 15 minutes or less. People using it sign in again when their grant
  ends. To end every existing sign-in at once, revoke the application's tokens in Zero Trust.
- [ ] **Microsoft 365 client secret** (if used): Email delivery on Notifications shows when it expires. Replace it at least 30 days before (3.11). The monitor doesn't track it as a credential.

**When someone changes roles or leaves:**

- [ ] Remove them from the Access policy (3.1), the Admins page (3.2), and `admins` in `deployment.json` (4.5) if they're there.
- [ ] Remove their address from email channels and from `email.allowedRecipients` (4.4).
- [ ] If they had a user-token source, remove it: **Remove** on its row for a token added on Sources (4.2), or 4.9 for a `sources` entry in `deployment.json`.

---

## 6. Troubleshooting

| What you see | Likely cause | Fix |
| --- | --- | --- |
| The Access login page loops, or "You don't have access" | The email isn't in the Access policy | Add it (3.1) |
| "Your session expired" in the app | The Access session ended | Reload the page and sign in again |
| No Add, Edit, or Mute buttons; "You have view-only access" | You're a viewer | Ask an admin (3.2) |
| Source shows **Secret missing** | The secret named in `deployment.json` isn't set | `npx wrangler secret put <NAME> --name cf-token-expiration-notifier` |
| Source shows **Failing** with "invalid or expired" | The scanning token expired, was deleted, or was disabled | Replace it (4.3) |
| A user source fails with a 403 on User API tokens | The token doesn't have **API Tokens Read** | Edit the token in **My Profile > API Tokens**, set **API Tokens** to **Read** in its User policy, select **Continue to summary** > **Update token**, then **Scan now**. The value doesn't change. |
| "The stored token can't be decrypted" | `CHANNEL_SECRET_KEY` changed (4.7) | The owner selects **Replace token** and pastes the token again |
| "Add token" says "This token never expires" | The token has no end date | Edit the token in **My Profile > API Tokens** and give it an end date, or create one with 1 year under **Token expiration** |
| "Add token" says the token belongs to someone else | A viewer pasted another person's token | Each person adds their own; an admin can add it for them |
| "Tokens in the audit logs that aren't monitored" lists tokens | Someone used a user token whose owner hasn't added one, or an account source can't list an account token | Ask the owner to add their token (4.2), or add **Account API Tokens Read** to the account source |
| "Can't check managed OAuth" on OAuth, or an account named under that section | The account source can't read Access applications | Add **Access: Apps and Policies Read** (or **Zero Trust Read**, which Gateway certificates also use) to that source's token (the value doesn't change), then **Scan now** on Sources or wait for the next scheduled scan. Scans of one credential type don't check it. |
| Source shows **Partly failing** with a permission name | The token can't read one resource type or zone | Add that permission to the token in Cloudflare (no secret change), then **Scan now** |
| "Data is {n} hours old" | No successful scan for 13 hours: scheduled scans stopped, or every source fails | Check Sources for errors, select **Scan now**, and check that the Cron Trigger still exists (**Workers & Pages** > the Worker > **Triggers**) |
| "Alerts are off" | No channel is turned on | Turn a channel on or add one (3.3) |
| Email test fails with `E_RECIPIENT_NOT_ALLOWED` | The address isn't in `email.allowedRecipients` | 4.4 |
| Email test fails with `E_SENDER_NOT_VERIFIED` | The domain of `email.from` isn't onboarded to Email Sending | 4.6 |
| "Email alerts can't be sent" on Notifications | Microsoft 365 is chosen but not set up, or Cloudflare is chosen without a sender (`email.from`) | Set up Microsoft 365 (3.11), or set up Email Service in `deployment.json` and deploy (4.6) |
| Microsoft 365: "Microsoft can't find this tenant" | Wrong tenant ID, or the wrong cloud (GCC High and DoD tenants aren't on `login.microsoftonline.com`) | Check the Directory (tenant) ID and the cloud |
| Microsoft 365: "This app isn't registered in the tenant" | Wrong client ID, or the app is in another tenant | Copy the Application (client) ID again |
| Microsoft 365: "Microsoft rejected the client secret" or "has expired" | The Secret ID was pasted instead of the Value, or the secret expired | Create a new secret and paste its Value (3.11) |
| Microsoft 365: "A Conditional Access policy … blocked the app's sign-in (AADSTS53003)" | A workload identity Conditional Access policy | Ask the Entra admin to allow or exclude the app |
| Microsoft 365 test: "didn't let the app send as … (ErrorAccessDenied)" | The app has no Application Mail.Send for that mailbox, or the assignment is less than 2 hours old | Run step 4 of 3.11 and check `Test-ServicePrincipalAuthorization`; wait up to 2 hours |
| Microsoft 365: "Microsoft Graph for this cloud isn't available in the tenant" | GCC High and DoD mixed up (AADSTS500011) | Choose the other one |
| Microsoft 365: "… Try again in a minute" (502) | Microsoft is unreachable, slow, or answered 5xx or 429 | Wait and try again; check the Microsoft 365 service health page |
| "You've sent 20 tests in the last 10 minutes" | The test limit (per admin, channel and email tests together) | Wait a few minutes |
| Microsoft 365 test: "… isn't a mailbox in this Microsoft 365 tenant" | Typo in the sender, or the mailbox is in another tenant | Fix the sender mailbox |
| "The Microsoft 365 client secret can't be read" | `CHANNEL_SECRET_KEY` changed (4.7) | Paste the client secret again (4.7 step 5) |
| Webhook test fails with "HTTP 401" or "HTTP 403" | The receiver rejected the auth header | Edit the channel and replace the header value |
| Webhook test fails with "Timed out after 10 s" or "Couldn't connect" | The receiver is down, slow, or blocks Cloudflare | Check the receiver; it must answer within 10 s |
| "Use a public hostname, not an IP address or internal name" | Webhooks can only go to public HTTPS hostnames | Use the receiver's public DNS name |
| "A scan is already running" | Another scan is in progress | Wait. A scan that died shows as Interrupted after 30 s, and you can start a new one. |
| OAuth says "Can't check the audit logs", or names accounts whose audit logs aren't read | Those account sources don't have **Account Settings Read** | Add it to the source's token (the value doesn't change), then **Scan now** |
| An edge certificate shows **Not issued** and **Validation timed out** | Cloudflare never issued it, and no other certificate in the zone covers its hostnames | Fix its validation and restart it, or delete it if nothing needs it (its page has the steps) |
| An edge certificate shows **Not issued** but **OK**, "Covered by …" | Its validation timed out, but another active certificate (often a wildcard) serves its hostnames | Nothing is broken. Delete it in Edge Certificates to clean up; leftover Total TLS orders look like this (decision 64) |
| A credential shows "Not refreshed" | Its source couldn't read that resource in the last scan | Fix the source (see the rows above); it refreshes on the next successful scan |
| A credential disappeared from the lists | It was deleted in Cloudflare (shown as Removed) | Nothing to do. Removed credentials are kept for 30 days. |
| Alerts keep coming for an account you no longer scan | No full scan has run since the source was removed, or deliveries that already failed are still being retried (up to 7 days) | Select **Scan now** on Sources (4.9). Retries stop on their own. |
| A `cf` command shows or creates things in the wrong account | Your shell exports `CLOUDFLARE_ACCOUNT_ID` for another account, which plain `npx cf` commands use instead of `accountId` | `unset CLOUDFLARE_ACCOUNT_ID`; `npm run setup`, `deploy`, and `teardown` already use `accountId` (2.7) |
| `cf` uses an API token instead of your sign-in, or setup gets `[9109] Unauthorized` | `CLOUDFLARE_API_TOKEN` or `CF_API_TOKEN` is set in your shell and lacks a permission | `unset CLOUDFLARE_API_TOKEN CF_API_TOKEN`, then `npx cf auth login` (2.5) |
| "deployment.json is missing" or "isn't complete" | Setup hasn't run in this folder, or a field is wrong | Run `npm run setup`, or fix the fields it lists (2.7) |
| Setup or the deploy fails on the custom domain | The hostname already has a DNS record | Delete the record (DNS > Records) and run it again (2.5) |

For anything else, check the logs (7.1).

---

## 7. Logs, data, and emergency stops

### 7.1 Logs

- **Dashboard:** go to **Workers & Pages > cf-token-expiration-notifier > Observability**. Filter on `event`:

  | Event | Means |
  | --- | --- |
  | `api_request` | One per API call, with `status`, `duration_ms`, `user_id` (the Access user ID, never the email), `role`, and `request_id` (the Ray ID). A path segment that holds an email address is logged as `:email` |
  | `authn_failed` | A request without a valid Access token |
  | `authz_denied` | A viewer tried an admin action (`reason_code: missing_role`) or someone else's token (`tenant_mismatch`), or a cross-site write was refused (`policy_denied`). Includes `source_ip`. |
  | `rate_limited` | An admin hit the test limit (20 per 10 minutes) |
  | `audit_event` | A change recorded in `audit_log` (channels, thresholds, email delivery, mutes, admins, user tokens, retries, manual scans, and system actions such as `source.retire`), with `action`, `actor` (`user` or `system`; the line's `user_id` says who), and `target` (an admin's address shows as `email`). The emails and the detail are only in `audit_log`. |
  | `scan_finished`, `scan_failed`, `scan_skipped` | Scan results, with `run_id` |
  | `email_send_failed`, `webhook_send_failed` | A digest or test didn't go out, with the channel, provider, and HTTP status (the message is in Alert history) |
  | `email_delivery_updated`, `email_microsoft365_removed`, `email_secret_unreadable` | Email delivery was changed; the stored Microsoft 365 secret couldn't be decrypted (`key_problem` says whether `CHANNEL_SECRET_KEY` is the cause) |
  | `usage_sync_failed`, `source_scan_crashed`, `api_unhandled_error` | Bugs or outages. They include the error and stack. |

  Logs never hold email addresses (decision 67). To find who a `user_id` is, look it up in
  **Zero Trust** > **Team & Resources** > **Users**, or run `cf zero-trust access users list --email <address>` and
  compare its `id`. The D1 `audit_log` table has the email for every change.

- **Live:** `npx wrangler tail cf-token-expiration-notifier`.
- **Audit trail:** every admin change (channels, thresholds, email delivery and its tests, mutes, admins, retries), every added or removed user token, and every manual scan is in the D1 `audit_log` table.

### 7.2 Looking at the data

```sh
npx cf d1 query <database ID> --sql "SELECT id, trigger, status, credentials_found, started_at FROM scan_runs ORDER BY started_at DESC LIMIT 5"
npx cf d1 query <database ID> --sql "SELECT at, actor, action, target FROM audit_log ORDER BY at DESC LIMIT 20"
npx cf d1 query <database ID> --sql "SELECT name, type, enabled, last_delivery FROM channels WHERE deleted_at IS NULL"
```

### 7.3 Restoring the database

D1 keeps point-in-time backups (Time Travel) for the last 30 days. Restoring replaces **all** current data with the
data from that time:

```sh
npx cf d1 time-travel restore <database ID> --timestamp <ISO time, such as 2026-12-10T12:00:00Z>
```

### 7.4 Emergency stops

None of these need a deploy.

| To stop | Do this |
| --- | --- |
| All alerts | Turn off every channel on **Notifications** |
| Scheduled scans | In **Workers & Pages**, select the Worker, go to **Triggers**, and delete the Cron Trigger from its **⋯** menu. The next deploy adds it back. |
| Access to the dashboard | Change or disable the Access application's policy |
| Everything | In **Workers & Pages**, select the Worker and remove its custom domain under **Settings > Domains & Routes** |
| A leaked scanning token | Delete or roll the token in Cloudflare right away; it's read-only, but treat it as an incident |
| A deploy that broke something | Roll back (7.5) |

### 7.5 Roll back a deploy

Cloudflare keeps every uploaded version of the Worker, so going back to the previous one takes a minute and no build:

1. List the recent deployments, newest first, and copy the `version_id` from the second one (the one before the bad
   deploy):

   ```sh
   npx cf workers deployments list --worker cf-token-expiration-notifier
   ```

2. Send all traffic to that version:

   ```sh
   npx cf workers deployments create --worker cf-token-expiration-notifier --strategy percentage \
     --versions '[{"version_id":"<previous version ID>","percentage":100}]'
   ```

   Add `--dry-run` first to see the request without sending it. The same rollback is in the dashboard: **Workers &
   Pages** > the Worker > **Deployments** > **⋯** > **Rollback**.
3. Reload any open dashboard tabs (they may still ask for the newer version's files), then select **Scan now** on
   **Sources** to check that scans work again.
4. Fix the code, then deploy as usual (2.8). The next `npm run deploy` replaces the rolled-back version.

A rollback is enough when the problem is in the code. It isn't enough when:

- **A migration was applied.** The migrations so far only add tables and columns, so the older code still runs against
  the newer schema. Don't undo a migration by hand.
- **The bad version wrote wrong data**, for example retired credentials or created alerts it shouldn't have. Restore
  D1 to a time before the deploy (7.3); that also undoes everything else since then, such as mutes and admin changes.
- **A secret changed after that version.** Cloudflare blocks the rollback unless you add
  `--bypass-deployment-checks`. Afterwards, check on **Sources** that every source still scans, and set any secret
  that's wrong again with `npx wrangler secret put <NAME> --name cf-token-expiration-notifier`.
- **The config changed something outside the Worker code**, such as the custom domain, the Cron Trigger, or the D1
  binding. A rollback doesn't change bound resources; fix them in `deployment.json` (or `cloudflare.config.ts`) and deploy again.

---

## 8. Reference

### Who can do what

| Action | Viewer | Admin | Needs a deploy |
| --- | --- | --- | --- |
| See credentials, alerts, sources, settings | Yes | Yes | — |
| Run **Scan now** | Yes | Yes | — |
| Add, edit, test, or delete channels | — | Yes | — |
| Change thresholds | — | Yes | — |
| Change email delivery (Email Service or Microsoft 365) | — | Yes | — (Email Service's sender and recipient allowlist need one) |
| Mute or unmute | — | Yes | — |
| Retry failed deliveries | — | Yes | — |
| Add or remove admins (except those in `deployment.json`) | — | Yes | — |
| Let someone sign in | — | — | Access policy in Zero Trust |
| Add or remove a source, allow a recipient, change permanent admins | — | — | Yes |

### Data kept

| Data | Kept for |
| --- | --- |
| Scan runs and their errors | 90 days |
| Alerts and deliveries | 365 days |
| Removed credentials | 30 days after removal |
| Audit log | 365 days |
| Token usage (requests per token) | 8 days |
| OAuth sign-ins (requests per person, recent changes) | 8 days |
| Database backups (Time Travel) | 30 days |

### Defaults

- **Scan schedule:** every 6 hours, `0 */6 * * *` UTC.
- **Thresholds:**
  - API tokens, service tokens, custom, origin, and client certificates: 30, 14, 7, 1 days
  - Edge certificates: 14, 7, 1 days
  - Access mTLS root CAs and Gateway certificates: 90, 60, 30, 14, 7, 1 days
- **Source failure alerts:** on, after 2 failed scans in a row.
- **Limits:** 20 channels, 20 recipients per email channel, 10 s per webhook call, mutes up to 1 year.

### More detail

- [ARCHITECTURE.md](ARCHITECTURE.md): how the parts fit together, with diagrams
- [README.md](README.md): commands, local development, fixtures
- [docs/ux/ux-spec.md](docs/ux/ux-spec.md): every screen, rule, and decision. Section 12 covers security, and section 16 lists the decisions.
