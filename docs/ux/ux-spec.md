# Credential expiry monitor: UX spec

| Field | Value |
| --- | --- |
| Status | Approved |
| Approved by / date | Project owner (Cloudflare Professional Services), 2026-12-10 |
| Spec version | 0.3 (2026-12-10) |
| Related docs | [`ARCHITECTURE.md`](../../ARCHITECTURE.md), [`RUNBOOK.md`](../../RUNBOOK.md), and [`README.md`](../../README.md); Cloudflare docs cited inline in sections 4 and 13 |

## 0. Summary

Credential expiry monitor is a single Cloudflare Worker that tracks when Cloudflare credentials expire across NIST's
Cloudflare accounts. It covers account API tokens, user API tokens (for people who opt in), Access service tokens,
and advanced certificates. A Cron Trigger scans every 6 hours with read-only tokens and stores the results in D1.
When a credential crosses an alert threshold, each channel gets one digest by email or webhook. The one job it
must do well: **nobody finds out that a credential expired because something broke.** Success means zero unplanned
expiries, every alert links to a page that says exactly what to renew and where, and the dashboard makes it obvious
when its own data can't be trusted (stale scans, failing sources, users who aren't covered).

## 1. Users and jobs

### 1.1 Users

| User | Goal | How often | Expertise | Main device |
| --- | --- | --- | --- | --- |
| Cloudflare admin (NIST network and security team, about 3–6 people) | Keep every credential renewed, own the alert settings, accept exceptions | Weekly review, and when alerted | Expert in Cloudflare | Desktop |
| Credential owner (engineer who created a token or runs a service that uses a service token) | Renew the one credential an alert names | When alerted (a few times a year) | Moderate. May not know where things are in the Zero Trust dashboard | Desktop. Mobile when opening the alert email |
| Operator (whoever deploys the Worker, for example the PS consultant) | Add scanning sources and confirm that scans and alerts work | At setup, then monthly | Expert, with `wrangler` access | Desktop |

Roles in the app: **Admin** (email listed in the `ADMIN_EMAILS` Worker variable, from `admins` in `deployment.json`, or added on the Admins page,
decision 35) and **Viewer** (anyone else Cloudflare Access lets in). Admins can change notifications and
thresholds, mute alerts, retry deliveries, and add or remove other admins.
Everyone can view everything and run "Scan now".

### 1.2 Jobs to be done

- When an alert arrives, I want to see exactly which credential is expiring, where it lives, and how to renew it, so I can fix it before something breaks.
- When I do my weekly review, I want to see everything that needs action across all accounts, most urgent first, so I can plan rotations.
- When someone asks "are we covered?", I want to see when the last scan ran, which sources failed, and whose user tokens we can't see, so I know whether "nothing due" really means nothing is due.
- When a credential is meant to expire, I want to mute its alerts with a reason, so the team doesn't learn to ignore alerts.
- When I set up alerting, I want to send a test to each channel, so I know alerts will actually arrive.
- When I audit credential hygiene, I want a list of credentials that never expire, so I can enforce credential lifetimes (NIST SP 800-53 IA-5).

### 1.3 Top tasks (ranked)

| # | Task | Target (clicks / seconds) | Screen |
| --- | --- | --- | --- |
| 1 | Open the credential named in an alert and get to the right Cloudflare page to renew it | 2 clicks (alert link → "Open in Cloudflare"), under 20 s | Credential detail |
| 2 | See everything that needs action across all accounts, most urgent first | 0 clicks (default view) | Credentials |
| 3 | Check that the data is current and complete | 0 clicks for freshness (header line), 1 click for details (Sources) | Credentials, Sources |
| 4 | Mute alerts for a credential that is meant to expire | 3 interactions (Mute → choose reason → Mute alerts), under 30 s | Credential detail |
| 5 | Add an email or webhook channel and send a test | At most 6 interactions, under 2 min | Notifications |
| 6 | Find out whether an alert was delivered, and if not, why | 1 click (Alert history), plus 1 for the Failed filter | Alert history |
| 7 | Review credentials that never expire | 1 click (No expiry tab) | Credentials |

### 1.4 Non-goals

- Renewing, rolling, refreshing, disabling, or deleting credentials from this dashboard. Scanning tokens are read-only, and every fix happens in the Cloudflare dashboard through deep links.
- Universal SSL certificates (Cloudflare manages them completely), custom uploaded certificates, SSL for SaaS custom hostname certificates, Origin CA certificates, mTLS client certificates, Global API keys, Cloudflare Tunnel tokens, and zone-scoped Access service tokens. See open questions 6 and 7 in section 16.
- Listing user API tokens for people who haven't connected their own read-only token. Cloudflare's API does not allow this (`GET /user/tokens` lists only "access tokens you created").
- Adding or editing scanning sources in the UI. A source is a Worker secret plus a config entry, so the UI shows instructions instead.
- Charts, trends, and KPI cards.
- Per-channel routing, per-account thresholds, escalation chains, and paging integrations. Webhooks are generic JSON only: no Slack, Teams, or Google Chat formats.
- An audit log screen. Admin changes are recorded in D1, and the UI shows only who last changed each section.
- More than one organization per deployment.

### 1.5 Assumptions

These are assumptions made during the interview (2026-12-10). Each one is also listed in section 16.

1. At launch the app monitors **NIST - Production** and **NIST - Staging**, each through its own account-owned scanning token. The design supports 1–50 accounts.
2. There are up to about 2,000 credentials in total. The realistic NIST number is about 300: about 50 members per account, 28 Production zones, and one advanced certificate pack per zone, give or take. The hard cap is 5,000 rows (see 5.1).
3. Admins are the emails in `ADMIN_EMAILS` plus those added on the Admins page. The Access application lets in NIST staff through the existing NIST Okta IdP.
4. Email goes out through Cloudflare Email Service from an onboarded NIST sending domain, on Workers Paid (any recipient allowed). Since decision 58, an admin can switch it on the Notifications page to a mailbox in the organization's own Microsoft 365 tenant (Microsoft Graph), with no deploy.
5. Webhooks are generic JSON. The likely first receiver is Splunk HEC, because Logpush already goes to Splunk, so webhook channels support a custom auth header.
6. Scanning tokens are Worker secrets named `SCAN_TOKEN_<NAME>`, each declared in the `SCAN_SOURCES` variable. Since decision 56, people can also paste their own read-only user API token on the Sources page; it's stored encrypted in D1, with no CLI or deploy.
7. The dashboard is used in English, in US Eastern or Mountain time. All times are shown in the browser's time zone.

## 2. Decisions the UI supports

| Screen | Question the user brings | How the screen answers it | Next action |
| --- | --- | --- | --- |
| Credentials, Needs action tab (default) | "Is anything about to expire or already broken, and where?" | Expired, failing, and expiring credentials across all accounts, sorted by urgency, with time left, scope, and last use. The header says when the data was last scanned. | Open a credential, or go straight to Cloudflare from the row's open link |
| Credentials, No expiry tab | "Which credentials break our lifetime policy?" | Credentials with no expiry date, with scope and last use | Open in Cloudflare to set an expiry, or mute the credential as an approved exception |
| Credentials, Muted tab | "What have we decided to ignore, and why?" | Muted credentials with their status | Open one to review or unmute it |
| Credential detail | "What exactly is this, who owns it, and how do I renew it?" | Plain-language consequence banner, expiry, last use, identifiers, owner, step-by-step renewal for this type, and this credential's alert history | "Open in Cloudflare" (primary). Admins can also mute or unmute. |
| Alert history | "Did the alert go out? Which deliveries failed?" | One row per alert, with the result for each channel and the error text when a delivery failed | Fix the channel in Notifications, then "Retry failed deliveries" |
| Sources | "Can I trust that 'nothing due' means nothing is due?" | Each source's last result and error with a fix hint, when each scanning token expires, user-token coverage ("2 of 54 members"), API tokens in the audit logs that no source sees (decision 57), and recent scans | Fix the failing token, add your own user API token (decision 56), add an account source (instructions), or Scan now |
| Notifications | "Who gets alerted, when, and does it work?" | Channels with their last delivery result, how email is sent (Cloudflare Email Service or Microsoft 365, decision 58), and alert thresholds for each credential type with the certificate renewal-window rule explained | Add channel, Send test, change email delivery, Save thresholds |
| OAuth (decision 63) | "Who signs in to our accounts with OAuth, from where, and which Access applications let CLIs and agents stay signed in too long?" | People who used an OAuth sign-in in the last 7 days, with their clients, accounts, IP addresses, requests, and recent changes; Access applications with managed OAuth, checked against Cloudflare's recommendation | Ask someone to revoke an authorization they don't need (Manage OAuth authorizations on their profile), or shorten an application's grant session (Edit in Cloudflare) |

Cut on purpose: credentials-per-account counts, a "total credentials" KPI, an expiry-timeline chart. None of these
change what anyone does next.

## 3. Information architecture

### 3.1 Navigation

Kumo `Sidebar` inside `Sidebar.Provider` (`variant="sidebar"`, `collapsible="icon"`, `mobileBreakpoint={768}`).
It's expanded by default at 1024px and wider and collapsed to icons by default at 768–1023px. Either state can be
toggled and is remembered. On mobile it becomes a sheet opened from a top bar.

- **Header:** `CloudflareLogo variant="glyph"` + "Credential expiry monitor".
- **Menu, in groups (decision 42):** each group is a `Sidebar.Group` with a `Sidebar.GroupLabel` (labels hide when collapsed).
  1. (no label) Overview (`SquaresFourIcon`, 5.12). No count.
  2. **Credentials:** All credentials (`StackIcon`; count: the unfiltered Needs action count), then one item per type page (5.13), each counting its own Needs action credentials (`StatusResponse.typeCounts`): Account API tokens (`KeyIcon`), User API tokens (`UserIcon`), Access service tokens (`RobotIcon`), Edge certificates (`ShieldCheckIcon`), Origin certificates (`HardDrivesIcon`), mTLS certificates (`CertificateIcon`), Gateway certificates (`ShieldStarIcon`).
  3. **Activity:** Alert history (`BellRingingIcon`). Count: alerts with retryable failed deliveries (`failedAlerts`, 4.2). Then OAuth (`SignInIcon`, 5.15, decision 63), no count.
  4. **Settings:** Sources (`PlugsConnectedIcon`; count: sources that are Failing, Partly failing, or missing a secret), Notifications (`BellIcon`), Admins (`UserGearIcon`, decision 35).
- **Counts:** `Sidebar.MenuBadge` isn't used, because it's styled as a "Beta" pill and hidden when the sidebar is collapsed. Instead:
  - The visible count is a `Badge variant="secondary"` at the end of the menu button. It's `aria-hidden`, and hidden when the count is 0 or the sidebar is collapsed.
  - The count is part of the button's accessible name through sr-only text: "Credentials, 9 need action", "Alert history, 2 failed to deliver", "Sources, 1 with errors".
  - When collapsed, the `MenuButton` `tooltip` includes the count: "Credentials · 9 need action".
  - Counts above 99 show "99+". The accessible name keeps the real number.
- **Footer:** an account menu button (`UserCircleIcon` + the signed-in email, truncated, full value and role in a `Tooltip`; only the icon when collapsed), with a role `Badge` (`secondary`, "Admin" or "Viewer") under it. The `DropdownMenu` holds a "Theme" radio group (System, Light, Dark; System is the default) and "Sign out", which goes to `/cdn-cgi/access/logout` (decision 36).

The browser title is `<Screen name> · Credential expiry monitor`.

### 3.2 Routes

Filters, sort, page, and open dialogs are kept in the URL so views can be shared and every state can be reached
directly.

| Route | Screen | Auth | Query params |
| --- | --- | --- | --- |
| `/` | Overview (5.12) | Cloudflare Access (any role) | `range` = a preset (`30m`, `1h`, `6h`, `12h`, `24h`, `7d` (default, omitted), `14d`, `30d`) or a typed duration (`3h`, `90m`, `72h`, `2d`); or `from` and `to` (ISO) for a fixed range. Any Credentials list parameter (`view`, `q`, `type`, `scope`, `status`, `sort`, `dir`, `page`) redirects to `/credentials` with the same query, for links in older digests. |
| `/credentials` | All credentials (5.1) | Access (any role) | `view` = `action` (default), `no-expiry`, `muted`, or `all`. `q` = search text. `type` = comma-separated credential types (4.1). `scope` = comma-separated account IDs or user IDs. `status` = comma-separated statuses (only with `view=all`). `sort` = `urgency` (default), `name`, `scope`, `expires`, or `last_used`. `dir` = `asc` or `desc`. `page` = page number, starting at 1. |
| `/account-tokens`, `/user-tokens`, `/service-tokens`, `/edge-certificates`, `/origin-certificates`, `/mtls-certificates`, `/gateway-certificates` | Credential type pages (5.13) | Access (any role) | Same as `/credentials`. `type` only on pages with more than one type. |
| `/credentials/:id` | Credential detail | Access (any role) | `mute=1` opens the mute dialog (admin only, ignored for viewers) |
| `/alerts` | Alert history | Access (any role) | `status` = `all` (default), `failed`, `partial`, `sent`, `pending`, or `skipped`. `channel` = channel ID. `credential` = credential ID (set by "View all alerts" on detail). `q` = search text. `page` |
| `/oauth` | OAuth (5.15, decision 63) | Access (any role) | `changes` = a person's user ID (opens their recent changes dialog, decision 68). `#managed-oauth` scrolls to the managed OAuth section. |
| `/sources` | Sources | Access (any role) | `run` = scan run ID (opens the scan errors dialog). `add=1` opens the "Add a source" dialog (viewers get the user token form); `add=user` opens it with User selected (from the User API tokens page and "Add your token"). `replace` = a dashboard source ID (opens the dialog to replace its token). `remove` = a dashboard source ID (opens the remove confirmation). `replace` and `remove` are ignored unless the signed-in user owns the token or is an admin (decision 56). |
| `/notifications` | Notifications | Access (any role; editing is admin only) | `channel` = channel ID or `new` (opens the channel dialog, admin only). `confirm` = `delete:<channel ID>` or `off:<channel ID>` (opens the confirmation, admin only). `email=1` opens the email delivery dialog (5.14), `email=remove` the confirmation that deletes the Microsoft 365 settings (5.5); both admin only, ignored for viewers |
| `/admins` | Admins (5.11) | Access (any role; editing is admin only) | `add=1` opens "Add admin". `remove` = email (opens the remove confirmation). Both admin only. |
| `*` | Not found | Access (any role) | — |

Dev and preview only (section 13.3): `fixture`, `role` (`admin` or `viewer`), `theme` (`light` or `dark`).

`:id` is an opaque, stable internal ID (`crd_` followed by 16 base32 characters, derived from type and Cloudflare
ID). It never contains a secret. Fixtures use readable IDs instead (`crd_default`, `crd_large_token`, `crd_large_cert`; 13.3).

## 4. Data to UI mapping

### 4.1 Entities and fields

Every value below comes from D1, which the scanner fills from the Cloudflare API. The browser never calls the
Cloudflare API.

**Credential (all types)**

| Entity | Field | Source (API / D1 / KV) | Type | Display format | Sortable | Filterable | When missing, show |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Credential | `type` | D1, set by the scanner from the endpoint used | enum | "Account API token", "User API token", "Access service token", "Advanced certificate". In the list it starts the second line under the name. | No (filter only) | Yes (Type) | Never missing |
| Credential | `name` | API token `name`. Service token `name`. Certificate: first entry of the pack's `hosts` | string, up to 120 characters | One line, truncated, links to detail. Full name in `Tooltip`. Wraps on the detail page. | Yes | Search | "Unnamed token" in `text-kumo-subtle` |
| Credential | `identifier` (second line under the name, after the type) | API token: `token_prefix` + `_…` + `token_suffix` → `cfat_…a1b2` (account) or `cfut_…c3d4` (user). Service token: `client_id`. Certificate: "{n} hosts · {CA label}" | string | `Text variant="mono-secondary"`, after the type label: "Account API token · cfat_…a1b2". IDs truncated in the middle (first 8 … last 6). | No | Search (full value) | Token: shortened token `id`. Certificate with no CA: "{n} hosts". |
| Credential | `scope` | Account: account name from the source scan. User token: the token owner's email | `{kind: "account" or "user", id, label}` | Account name, or `UserIcon` + email for user tokens. Truncated, with `Tooltip`. | Yes | Yes (Scope) | Account ID shortened (`0ebed5…b8be`) |
| Credential | `zoneName` | Certificate: zone of the pack | string | Second line under scope | No | Search | Hidden (not shown for account- or user-scoped items) |
| Credential | `expiresAt` | API token `expires_on`. Service token `expires_at` (null when `duration` is `forever`). Certificate: earliest `certificates[].expires_on` in the pack | ISO datetime or null | First line relative ("in 6 days", "in 20 hours", "3 days ago"), second line absolute ("Dec 16, 2026") | Yes | No | "No expiry" with `InfinityIcon`. Cloudflare-managed certificates with no certificate yet (decision 64): "Not issued yet" while Cloudflare is issuing it, otherwise "Not issued" with `statusReason` on a second line ("Validation timed out", or "Covered by *.example.com") |
| Credential | `status` | Worked out by the API when it's requested (4.2) | enum | `Badge` with icon and label (section 8) | Yes (urgency) | Tabs, plus Status on the All tab | Never missing |
| Credential | `statusReason` | Worked out: "Leak reported by github", "Validation timed out", "Disabled in Cloudflare", "Covered by *.example.com" (decision 64) | string | Detail banner. In the list, a `Tooltip` on the status badge. | No | No | Hidden |
| Credential | `lastUsedAt` | API token `last_used_on`. Service token `last_seen_at`. Not applicable to certificates. | ISO datetime or null | Relative ("12 days ago"), absolute in `Tooltip` | Yes | No | Tokens: "No recorded use". Certificates: "—" with screen-reader text "Not applicable". |
| Credential | `owner` | Account token: `creator_email_at_creation`. User token: email of the source's user. Service token or certificate: none | string or null | Detail only | No | Search | Account token: "Unknown". Others: row hidden on the detail page. |
| Credential | `createdAt` | API token `issued_on`. Service token `created_at`. Certificate: `uploaded_on` of the primary certificate | ISO datetime | Detail: absolute date | No | No | "—" |
| Credential | `cloudflareId` | API token `id`, service token `id`, certificate pack `id` | string | Detail: `InlineCopyText`, truncated in the middle | No | Search | Never missing |
| Credential | `cloudflareState` | Token `status` (active/disabled/expired), service token `enabled`, pack `status` | string | Detail: "Cloudflare status: Validation timed out" (snake_case turned into a sentence-case phrase) | No | No | "—" |
| Credential | `mute` | D1 `mutes` | `{by, at, reason, note, until}` or null | `Badge` "Muted" plus a detail banner | No | Muted tab | Not muted |
| Credential | `notRefreshed` | Worked out: the latest run's result for this credential's (scope, resource type) errored, so the row holds older data (4.2) | boolean + `lastSeenAt` | `Badge` (`outline`) "Not refreshed" in the list. Detail banner. | No | No | Hidden |
| Credential | `isScannerToken` | Worked out: the token ID matches the verified ID of a source's own token | boolean | `Badge` (`outline`) "Scanner token" next to the name | No | No | Hidden |
| Credential | `cloudflareUrl` | Built from type, account ID, and zone (4.2 deep links) | URL | "Open in Cloudflare" button or icon button | No | No | Never missing |
| Credential | `removedAt`, `removedReason` | D1. Set when a successful scan of the scope no longer finds the credential (`not_found`), or when a full scan finds that its source is no longer in `SCAN_SOURCES` (`source_removed`, decision 55) | ISO datetime or null; reason `not_found`, `source_removed`, or null | Detail only: `Badge` "Removed" plus a banner. Hidden from all list tabs. | No | No | Hidden |
| API token | `usage` | Audit Logs v2 events by the token on scanned accounts (decision 37) | `{requests, series[42], ipCount, last}` or null | List: sparkline + compact total; Last used's second line shows the last source | Yes | No | "—" (not applicable, or the account's source lacks Account Settings Read) |
| API token | `modifiedAt`, `permissions` | Token `modified_on`; `policies[].permission_groups[].name` (first 2 and the total) | ISO datetime; `{names, total}` | Optional list columns; Modified on detail | Modified: Yes | No | "—" |

**Type-specific fields (detail page only)**

| Entity | Field | Source (API / D1 / KV) | Type | Display format | Sortable | Filterable | When missing, show |
| --- | --- | --- | --- | --- | --- | --- | --- |
| API token | `permissions` | `policies[].permission_groups[].name`, deduplicated | string[] | Comma-separated, first 5, then a `Collapsible` "Show all {n}" | No | No | "—" |
| API token | `notBefore` | `not_before` | ISO datetime | Shown only when it's in the future: "Not active until {date}" | No | No | Hidden |
| API token | `ipRanges` | `condition.request_ip.in` length | number | "Restricted to {n} IP ranges" | No | No | "No IP restriction" |
| Service token | `duration` | `duration` | Go duration string | "1 year (8760h)". `forever` → "Never expires" | No | No | "—" |
| Service token | `tags` | `tags` | map | `key: value` list | No | No | "No tags" |
| Service token | `leak` | `leak_reported_at`, `leak_reporter`, `leak_report_url` | object or null | Error banner. The report URL is a `Link` with `Link.ExternalIcon` (dashboard only, never in alerts). | No | No | Hidden |
| Certificate | `hosts` | Pack `hosts` (up to 50) | string[] | List, first 10, then a `Collapsible` "Show all {n} hosts" | No | Search | Never missing |
| Certificate | `validityDays` | Pack `validity_days` | 14, 30, 90, or 365 | "2 weeks", "1 month", "3 months", "1 year" | No | No | "Unknown" (renewal window assumed to be 30 days) |
| Certificate | `certificateAuthority` | Pack `certificate_authority` | enum | `lets_encrypt` → "Let's Encrypt", `google` → "Google Trust Services", `ssl_com` → "SSL.com" | No | No | "—" |
| Certificate | `validationMethod` | Pack `validation_method` | enum | "TXT", "HTTP", "Email" | No | No | "—" |
| Certificate | `validationErrors` | Pack `validation_errors[].message` | string[] | Listed inside the "Needs attention" banner | No | No | Hidden |
| Certificate | `certificates` | Pack `certificates[]`: `signature`, `expires_on`, `status` | array | Small `Table`: Signature, Expires, Status | No | No | "No certificates issued yet" |

**Supporting entities**

| Entity | Field | Source (API / D1 / KV) | Type | Display format | Sortable | Filterable | When missing, show |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Scan run | `startedAt`, `finishedAt` | D1 `scan_runs` | ISO datetime | Absolute date and time. Duration as "6 s" or "1 min 4 s". | No (newest first) | No | Duration: "—" while running |
| Scan run | `trigger`, `triggeredBy` | D1 | `cron` or `manual` + email | "Scheduled", or "Manual · {email}" | No | No | "Manual" |
| Scan run | `status` | D1. `interrupted` is worked out (heartbeat more than 30 s old, 4.3) | enum | `Badge` (section 8) | No | No | Never missing |
| Scan run | `credentialsFound`, `alertsSent` | D1 | number | Thousands separator | No | No | "—" |
| Source | `label` | `SCAN_SOURCES[].label`, else the account name or user email from the last scan. Dashboard sources: the owner's Cloudflare email | string | Name column, with the secret name under it as `InlineCopyText` (dashboard sources: "Added here, {date}" or "Added here by {email}, {date}") | No | No | The secret name |
| Source | `kind` | `SCAN_SOURCES[].kind`; dashboard sources are always `user` | `account` or `user` | "Account" or "User" | No | No | Never missing |
| Source | `origin`, `added` | `config` (SCAN_SOURCES) or `dashboard` (D1 `user_sources`, decision 56) | enum + `{by, at}` or null | See `label`. Dashboard sources owned by the signed-in user (or any source for admins) get "Replace token" and "Remove" buttons. | No | No | `added` is null for `config` |
| Source | `status`, `consecutiveFailures`, `lastError` | D1 (last run) | enum + object | `Badge` + error text + fix hint (5.4) | No | No | "Not scanned yet" |
| Source | `token.expiresAt` | The `verify` endpoint for the source's own token | ISO datetime or null | Relative + absolute. Uses the same colors and icons as credential status. | No | No | "No expiry" with a warning badge |
| Source | `coverage[]` | D1 (last run): per account, per resource type, count or error | array | Compact list: "Account API tokens · 42", "Certificates · 28 of 28 zones" | No | No | "Not scanned yet" |
| User coverage | `totalMembers`, `covered[]`, `uncovered[]` | `GET /accounts/{id}/members` (needs Account Settings Read), merged across accounts and deduplicated by email | numbers and string[] | `Meter` "{covered} of {total} members", plus lists | No | No | Section shows "Member list unavailable" (5.4) |
| Unknown token | `tokenId`, `name`, `kind`, `ownerEmail` | Audit Logs v2 `actor.token.id`, `actor.token.name`, `actor.type`, `actor.email`, kept in D1 `token_actors` by the usage sync (decision 57) | strings | Token name (or "Unnamed token") with the ID as `InlineCopyText`; Owner: the email, or "Account token" | No (most recently used first) | No | "Unnamed token", "Unknown user" |
| Unknown token | `accounts`, `requests`, `lastUsedAt`, `last` | D1 `token_actors`, `token_usage_hourly`, `token_usage_events` (7-day window) | array, number, ISO, object | Account names; thousands separator; relative time with IP and client under it | No | No | — |
| Unknown token | `ownerCovered` | The owner's email matches a user source | boolean | Changes the "What to do" text (5.4) | No | No | — |
| OAuth person (decision 63) | `userId`, `email` | Audit Logs v2 events with `actor.context = "oauth"`: `actor.id`, and the newest `actor.email` (not every event has it), kept in D1 `oauth_users` | string, string or null | Email, or "Unknown user" with the ID | Most recent first | No | — |
| OAuth person | `clients`, `accounts`, `ips`, `requests`, `changes`, `errors`, `lastSeenAt` | D1 `oauth_activity_hourly` (7-day window); clients from the user agent (`shared/network.ts`: cf CLI, Wrangler, Cloudflare MCP server, …) | arrays, numbers, ISO | 5.15 | No | No | — |
| OAuth person | `recentChanges` | D1 `oauth_events`: the 25 newest create, update, and delete events per person and account; 10 shown | array | 5.15 | Newest first | No | Not shown when empty |
| Alert | `createdAt`, `kind`, `thresholdDays` | D1 `alerts` | — | "7 days left", "1 day left", "Expired", "Leak reported", "Renewal failing", "Source failing" | No (newest first) | Status, channel, search | — |
| Alert | `subject` snapshot | D1 (credential name, type, scope copied at alert time) | object | Name links to detail (or Sources for source alerts) | No | Search | Keeps the snapshot after the credential is removed |
| Alert | `status`, `deliveries[]` | D1 `alert_deliveries` | enum + array | Status `Badge`. One line per channel: icon + channel name, plus error text when failed. | No | Yes | — |
| Channel | `name`, `type`, `enabled` | D1 `channels` | — | Text, "Email" or "Webhook", `Badge appearance="dot"` | No | No | — |
| Channel | `recipients` | D1 | string[] | First 2 + "+{n} more" | No | No | — |
| Channel | `webhook.urlDisplay` | Server-built: scheme + host + "/…" | string | `Text variant="mono-secondary"` | No | No | — |
| Channel | `webhook.hasAuthHeader`, `hasSigningSecret` | D1 (flags only, never the values) | boolean | "Auth header set", "Signed" | No | No | "None" |
| Channel | `lastDelivery` | D1 (latest delivery or test) | object | "Sent 2 hours ago" or "Failed 2 hours ago: HTTP 401" | No | No | "No deliveries yet" |
| Settings | `thresholds` | D1 `settings` | `number[]` per type | Checkbox groups | No | No | Defaults (4.2) |
| Settings | `alertFrom` | The sender of the current email delivery (`EmailDelivery.from`, decision 58) | string | Used for the "Email alerts can't be sent" banner | No | No | null when email can't be sent |
| Email delivery | `provider`, `from` | D1 `settings` row `emailDelivery`; before anyone saves it, Cloudflare when the Worker has the `EMAIL` binding, otherwise Microsoft 365 (not set up). Cloudflare's sender is `ALERT_FROM`. | enum, string | "Sent with" and "From" rows in the Email delivery card (5.5) | No | No | "Not set" (danger text) and an error banner |
| Email delivery | `microsoft365.{cloud, tenantId, clientId, sender, hasClientSecret, secretExpiresAt}` | D1 `settings` (the client secret is stored encrypted and only reported as set) | object | Cloud label, IDs as `InlineCopyText`, "Set · expires {date}" with an "Expiring" (30 days or less) or "Expired" `Badge` | No | No | Rows hidden when Microsoft 365 was never set up |
| Settings, Channel | `updatedBy`, `updatedAt` | D1 `audit_log` (latest entry for the section) | email + datetime | "Last changed by {email}, {date}" | No | No | Hidden |
| Me | `email`, `role` | Access JWT + `ADMIN_EMAILS` + D1 `admins` | — | Sidebar footer | No | No | — |

### 4.2 Derived values and formatting rules

**Time left.** `msLeft = expiresAt − now`. `daysLeft = floor(msLeft / 86,400,000)`, and it is negative once the
credential has expired. The API works out `status` when each request comes in, not at scan time, so a credential
can't stay "Expiring" after it has actually expired. The client re-renders relative labels every 60 seconds.

**Renewal window (certificates only).** This is when Cloudflare starts trying to renew
([Validity periods and renewal](https://developers.cloudflare.com/ssl/reference/certificate-validity-periods/)):

| `validityDays` | Renewal window |
| --- | --- |
| 90, 365, or unknown | 30 days |
| 30 | 7 days |
| 14 | 3 days |

**Effective alert thresholds.**

| Type | Setting | Default | Rule |
| --- | --- | --- | --- |
| API tokens (account and user) | `thresholds.apiTokens` | 30, 14, 7, 1 | All selected thresholds apply |
| Access service tokens | `thresholds.serviceTokens` | 30, 14, 7, 1 | All selected thresholds apply |
| Edge certificates, Cloudflare-managed (universal, advanced, custom hostname) | `thresholds.certificates` | 14, 7, 1 | Only selected thresholds **smaller than** that certificate's renewal window apply, so normal auto-renewals stay quiet. **1 day always applies**, whatever is selected, so every certificate alerts at least once before it expires. For example, a 1-month certificate (7-day window) with the defaults alerts only at 1 day, and a 2-week certificate with only 30 selected still alerts at 1 day. |
| Custom certificates | `thresholds.customCertificates` | 30, 14, 7, 1 | All selected thresholds apply: Cloudflare doesn't renew the certificates below (decision 46). |
| Origin certificates (Origin CA, Authenticated Origin Pulls) | `thresholds.originCertificates` | 30, 14, 7, 1 | All selected thresholds apply |
| Client and mTLS certificates (API Shield client, account mTLS) | `thresholds.mtlsCertificates` | 30, 14, 7, 1 | All selected thresholds apply |
| Access mTLS root CAs | `thresholds.accessCertificates` | 90, 60, 30, 14, 7, 1 | All selected thresholds apply. Earlier defaults: replacing a root CA means reissuing client certificates. |
| Gateway certificates | `thresholds.gatewayCertificates` | 90, 60, 30, 14, 7, 1 | All selected thresholds apply. Earlier defaults: a new Gateway CA has to be deployed to every inspected device. |

The groups are `THRESHOLD_GROUPS` in `shared/credentials.ts`. Settings saved with decision 41's single `uploadedCertificates` list carry it over to the custom, origin, and client/mTLS groups; the root CA groups start from their defaults. A `PUT` that leaves a group out keeps its stored value.

An expiry alert is always sent, and "Needs attention" alerts are always sent immediately. Neither can be turned off. Muting stops threshold, expiry, and certificate "Renewal failing" alerts (a muted certificate is one you expect to lapse), but not a leak report alert: a leak is a new security event, so it alerts even when the token is muted.

**Status (first match wins).**

| # | Status | Rule |
| --- | --- | --- |
| 0 | Removed | `removedAt` is set (4.3). Detail page only: removed credentials are left out of every list tab. |
| 1 | Needs attention | Service token with `leak_reported_at` set, or a certificate pack whose `status` ends in `_timed_out` (unless another active certificate in the zone covers all its hostnames: then OK, decision 64), or a pack with non-empty `validation_errors` **and** `daysLeft ≤` its largest effective threshold. Validation errors earlier than that are normal during auto-renewal, so the pack shows as Renewing. |
| 2 | Disabled | API token `status = disabled`, or service token `enabled = false` (without a leak), or pack `status` is `inactive` or `deactivating` |
| 3 | Expired | `expiresAt ≤ now`, or API token `status = expired`, or pack `status = expired` |
| 4 | Expiring | `daysLeft ≤` the largest effective threshold for this credential |
| 5 | Renewing | Certificates only: `daysLeft ≤` renewal window but not yet Expiring, or pack `status` is `initializing`, `pending_validation`, `pending_issuance`, `pending_deployment`, or `holding_deployment` |
| 6 | No expiry | `expiresAt` is null (token without an expiry, or service token `duration = forever`) |
| 7 | OK | Everything else |

Certificate packs with `status` of `deleted`, `pending_deletion`, or `pending_cleanup`, and packs whose `type` isn't
`advanced`, are not stored.

**Tabs.**

- **Needs action** = Needs attention + Expired + Expiring, minus muted credentials.
- **No expiry** = No expiry, minus muted credentials.
- **Muted** = every muted credential, whatever its status.
- **All** = everything not removed.

**Urgency sort (the default).**

1. Needs attention, by `expiresAt` ascending.
2. Expired, most recently expired first. A credential that just expired is more likely still in use than one that expired long ago.
3. Expiring, by `expiresAt` ascending.
4. Renewing and OK, by `expiresAt` ascending.
5. No expiry, by name.
6. Disabled, by name.

Ties break by name, ascending. When sorting by Expires or Last used, empty values sort last in both directions.

**Alert rules (evaluated at scan time, shown in Alert history).**

- Muted and disabled credentials don't create threshold, expiry, or "Renewal failing" alerts. Leak reports are the exception: the service token is Disabled (and may be muted) but still raises a "Needs attention" alert.
- For each effective threshold `T` where `daysLeft ≤ T`, make sure an alert row exists with the unique key `(credential, T, expiresAt)`. If several thresholds come due in the same scan, only the smallest `T` is `pending`. The others are inserted as `skipped` with the reason "superseded". A threshold is also skipped if a smaller threshold for the same `(credential, expiresAt)` was already sent.
- When a credential expires, it gets the row `(credential, 0, expiresAt)`, shown as "Expired".
- "Needs attention" alerts use the key `(credential, "attention", episode start)`. An episode starts at the first scan that sees the condition and ends at the first scan that doesn't. A pack moving between failing statuses within one episode doesn't alert again.
- A "Source failing" alert fires when a source's `consecutiveFailures` reaches 2, if that setting is on (it's on by default). The key is `(source, first failed run)`.
- Renewal resets the cycle: a new `expiresAt` makes new keys. Undelivered alerts for the old `expiresAt` are marked `skipped` with the reason "renewed".
- Each scan sends at most one digest per enabled channel. The digest contains every `pending` alert plus every `failed` delivery for that channel that is less than 7 days old. A delivery still failing after 7 days stays `failed` for good: its error becomes "Gave up after 7 days" and it has no `nextRetryAt`.
- Deliveries are created for each channel that is on when a digest is sent. If no channel is on, the alert stays `pending` (Delivery column: "No channel is on"). It goes out in the first digest after a channel is turned on, if it's less than 7 days old. After 7 days with no channel it becomes `failed` with the error "No channel was on".

**Alert status** (worked out from the alert's deliveries, first match wins):

| # | Status | Rule |
| --- | --- | --- |
| 1 | Skipped | The alert itself was skipped (`skipReason` is `superseded` or `renewed`). It has no deliveries. |
| 2 | Pending | Any delivery is `pending`, or the alert has no deliveries yet and is less than 7 days old |
| 3 | Sent | Every delivery is `sent` |
| 4 | Failed | Every delivery is `failed`, or no channel was on for 7 days |
| 5 | Partly failed | Some deliveries are `sent` and some are `failed` |

`failedAlerts` (in `/api/status`, the sidebar count, the Alert history banner, and the Retry button) counts alerts with
at least one `failed` delivery that can still be retried (less than 7 days old). `AlertsResponse.failedCount` is the
same number.

**Scan results and source status.**

- The scanner records one result for each (source, account, resource type). Resource types for account sources: account API tokens, Access service tokens, and advanced certificates (one result per zone, rolled up). For user sources: user API tokens.
- Source status, first match wins:

| # | Status | Rule |
| --- | --- | --- |
| 1 | Secret missing | The secret named in `SCAN_SOURCES` isn't set. Never for dashboard sources: their token is always stored. |
| 2 | Failing | The token's own `verify` call fails (invalid, expired, or disabled), or every resource result errored. Also a dashboard token that can't be decrypted ("The stored token can't be decrypted.", hint "CHANNEL_SECRET_KEY changed. Select Replace token and add the token again."). |
| 3 | Partly failing | Some resource results errored, including some zones |
| 4 | OK | Every resource result succeeded |
| 5 | Not scanned yet | No run has included this source |

- `consecutiveFailures` counts the runs in a row where the source was Secret missing, Failing, or Partly failing. It resets to 0 on the first OK run. A missing permission is a blind spot, so Partly failing counts.
- Run status: **Succeeded** when every scanned source is OK. **Failed** when no resource result succeeded. **Partial** otherwise. A source with a missing secret that has never been scanned doesn't affect the run status, because it has no credentials that could go stale; it shows only on Sources and in the sidebar count. If a secret goes missing after its source was scanned, that source's credentials become Not refreshed and the run is Partial.
- **Not refreshed** and **removal** are worked out per (scope, resource type), and per zone for certificates. For example, a 403 on Account API tokens in NIST - Staging marks only Staging's account tokens Not refreshed. Its service tokens and certificates refresh normally.
- **User coverage:** members are read from every account source that has Account Settings Read, merged and deduplicated by email. If only some accounts can be read, the total counts only those, and a note names the accounts left out. If none can be read, the meter is hidden (5.4). A dashboard source counts as covered as soon as it's added, because its owner's email is known from the token check.

**User tokens added on the Sources page (decision 56).**

- Anyone signed in can paste a user API token. Before anything is stored, the Worker checks it with the token itself, in this order, and each failure is a field error that says what to change:
  1. Format: not empty, no spaces, 20–400 characters, and not an account token (`cfat_` prefix).
  2. `GET /user/tokens/verify`: the token must be active.
  3. `GET /user`: needs User Details Read. Gives the owner's Cloudflare user ID and email.
  4. `GET /user/tokens/{id}` (the token's own details): needs API Tokens Read, the same permission the scan uses to list tokens.
  5. Least privilege, failing closed: the allow policies may hold only **API Tokens Read** and **User Details Read**, on user resources only (`com.cloudflare.api.user…`). Any other permission (even another Read one), any account or zone resource, or a policy list that can't be read is rejected, and up to 3 of the extras are named. Deny policies are ignored, because they only take access away.
  6. An end date (decision 59): a token that never expires is rejected ("This token never expires. The monitor only takes tokens with an end date, so it can remind you to replace them. Edit the token in My Profile > API Tokens and give it an end date, or create a new one with 1 year under Token expiration, then paste it here."). Every stored secret then has a rotation schedule, and the monitor alerts before it ends.
- Viewers can only add a token whose Cloudflare email matches their Access email; admins can add anyone's. A user already covered by a `SCAN_SOURCES` user source is rejected (`409`).
- One source per Cloudflare user (ID `usr_` + a stable hash of the user ID; `SCAN_SOURCES` IDs can't start with `usr_`). Adding a token for a user who already has one replaces it; "Replace token" sends the source ID and is rejected if the new token belongs to someone else.
- The token value is encrypted with AES-GCM and `CHANNEL_SECRET_KEY` (the same key as channel secrets), with the table, column, and source ID as additional authenticated data (format `v2`), so a copy pasted into another column (for example a webhook header) can't be decrypted. It's stored in D1 `user_sources`, never returned, logged, or written to `audit_log`; only the token ID and owner email are. The source and its `audit_log` row are written in one batch.
- Every scan checks the token's own permissions again. If its owner widened it, the source fails with "The token can now do more than read your tokens ({permissions})." and the hint "Edit the token in My Profile > API Tokens so it only has API Tokens Read and User Details Read in a User policy, then select Scan now. Or select Replace token and add a new read-only token.", and its tokens aren't refreshed.
- Up to 200 dashboard sources. Scans read up to 6 sources at a time and load every stored token in one query.
- The owner or an admin can remove a dashboard source. For a viewer, the owner is part of the lookup, and someone else's source gets the same `404` as one that doesn't exist (decision 59). Its credentials are retired at once (`removed_reason = 'source_removed'`, as in decision 55) and its source state is deleted. If a scan was running, it retires that source again after storing its results. `SCAN_SOURCES` sources can't be removed from the dashboard (`409`).
- Decision 55's guard still holds: when `SCAN_SOURCES` is empty or unreadable, a full scan retires nothing, even if dashboard sources exist.
- After a token is added or replaced, the dashboard runs a scan of the User API tokens page (decision 45), so the new source shows its result right away.

**Unknown tokens (decision 57).**

- The usage sync (decision 37) also stores, per token and account, the newest audit event's `actor.type`, `actor.email`, and `actor.token.name` in D1 `token_actors`, kept for 8 days. The first sync of an account after migration 0006 reads the whole 7-day window again, once (`usage_sync.actors_backfilled`), so the list is complete at once. `synced_through` never moves backwards, so a backfill that stops at its page budget doesn't shrink the usage window.
- A token is **unknown** when it was used in the 7-day usage window and no credential row has its Cloudflare ID (removed ones included: a deleted token isn't unmonitored) and it isn't a source's own scanning token.
- `kind`: `user` when `actor.type = "user"` (the owner is `actor.email`), `account` when `actor.type = "account"`, otherwise `other`. Account tokens don't always have a name in the audit logs.
- Only accounts whose source has Account Settings Read are covered. When none has it, `available = false`.
- Up to 200 tokens, most recently used first; `truncated` says there are more.
- The list is informational. Unknown tokens don't create alerts.

**Managed OAuth settings (decision 61).**

- Access managed OAuth makes Access an OAuth server for an application, so CLIs and AI agents can sign in for a person. Each sign-in gets an opaque access token (default 15 minutes) and a refresh token (the grant) that lasts for the app's grant session. The grants can't be listed: the API has no endpoint for them (only revoke, per app or per user), and a user's active sessions are their Access sessions, not grants. So the monitor checks each app's settings instead of tracking tokens.
- Full scans of account sources read `GET /accounts/{id}/access/apps` (like members, not scoped scans) and keep the apps whose `oauth_configuration` is present and not `enabled: false` (always on for `end_user` apps): ID, name, type, domain, `grant.session_duration`, `grant.access_token_lifetime`, dynamic client registration (any localhost, any loopback, up to 20 allowed redirect URIs), and whether the device authorization grant is on. Up to 200 apps per account, stored in the source's state (`source_state.state.oauthApps`; no migration).
- Optional, like decision 41's resources: it needs Access: Apps and Policies Read or Zero Trust Read (the copy names the narrower one first). A `403` stores `null` (shown as "can't check"); any other error is a scan error for "Access applications (managed OAuth)" and keeps the last list. It never changes the source status. Before the first full scan with this check, nothing is stored and the section says the settings appear after the next full scan.
- Findings, worked out when `GET /api/oauth` and `GET /api/overview` are answered (`shared/oauth.ts`), from Cloudflare's recommendation for CLI and agent clients (5–15 minute access tokens, 1–2 week grant sessions): `long_grant` when the grant session is over 14 days, `long_access_token` when the access token lifetime is over 15 minutes. Durations are Access's Go format (`730h`, `2h45m`). A value left at Cloudflare's default (`null`) or one that can't be read isn't a finding. Dynamic client registration and device authorization are shown, not judged: localhost and loopback redirects are how CLI clients sign in.
- Apps from two sources that read the same account appear once. Apps with a finding come first, then by name.
- Informational only (the user, 2026-12-17): no alerts. The OAuth page lists the apps (5.15; on Sources until decision 63), the Overview counts the apps with a finding (5.12), and the Access service tokens page shows a notice when an app has a finding (5.13).
- Durations show as "about 30 days (730h)", "14 days (336h)", "2 hours 45 minutes", "15 minutes"; anything that isn't whole minutes is shown as stored. A default grant session shows "Cloudflare default" (Cloudflare doesn't document it); a default access token lifetime shows "Default (15 minutes)".

**OAuth sign-ins (decision 63).**

- `cf auth login`, `wrangler login`, and MCP servers sign in to the Cloudflare API with OAuth. Cloudflare has no API that
  lists OAuth authorizations or when they end: each person sees theirs on their profile (Manage OAuth authorizations),
  the access token lasts an hour, and the refresh token lasts until it's revoked. So the monitor shows activity, not a
  list of sign-ins that are still valid, and doesn't alert.
- Account Audit Logs v2 records every OAuth request with `actor.context = "oauth"`, `actor.type = "user"`, `actor.id`,
  usually `actor.email`, the IP address, and the user agent. The usage sync (decision 37) asks for
  `actor_context=api_token` and `actor_context=oauth` in the same read, in the same whole hours, and replaces those hours
  in D1 `oauth_activity_hourly` (per account, person, hour, IP, and client), `oauth_users` (each person's newest email),
  and `oauth_events` (the 25 newest changes per person and account). Kept for 8 days, like usage. The first sync after
  migration 0007 rereads the 7-day window once (`usage_sync.oauth_backfilled`).
- `GET /api/oauth` merges people across accounts by Cloudflare user ID, most recently seen first, up to 200. A change is a
  create, update, or delete action. Needs Account Settings Read on the account source, like usage; when no account has
  been read, `available = false`. `checked` is false until a scan has tried any account, and each account has a
  `state` from its last read (`usage_sync`): `read`, `no_permission` (HTTP 403), `failing` (another error), or
  `not_read`. Client labels are mapped again when read, so rows stored before a client was named show the name.

**Never-issued certificates (decision 64).**

- A certificate pack whose validation timed out before Cloudflare issued anything has no certificates and no expiry
  date. Lists show "Not issued" with the reason; packs Cloudflare is still issuing show "Not issued yet".
- Full scans check, per zone, whether another active pack covers every hostname of a timed-out pack with a certificate
  that's still valid (the same name, or a wildcard one label above it). The one valid longest is stored as
  `certificate.coveredBy` (pack ID and type, the covering host patterns, and its first active certificate's expiry).
- A covered pack is OK with the reason "Covered by {patterns}" (the detail banner says it in full) and gets no alerts until that
  certificate expires; then it needs attention again. Visitors get the covering certificate, so nothing is broken. A
  typical case is a leftover single-hostname Total TLS order whose hostname a wildcard Advanced certificate covers.
- The attention alert for a pack that was never issued says "Certificate never issued: {pack status}" instead of
  "Certificate renewal failing".

**Time formatting.**

- Absolute times use the browser's time zone with an abbreviation: "Dec 16, 2026, 2:00 PM EST" (`Intl.DateTimeFormat`, `en-US`). Dates alone look like "Dec 16, 2026".
- Relative times: under 1 minute "just now". Under 60 minutes "{n} minutes". Under 48 hours "{n} hours". Up to 365 days "{n} days". Beyond that "{n} years". Use `Intl.RelativeTimeFormat` with `numeric: "always"`, for example "in 6 days" or "3 days ago".
- Every relative time has a `Tooltip` showing the absolute local time and UTC: "Dec 16, 2026, 2:00 PM EST (19:00 UTC)".
- Numbers use `Intl.NumberFormat` ("1,204").
- Durations: `8760h` → "1 year (8760h)", `17520h` → "2 years (17520h)", `720h` → "30 days (720h)", `forever` → "Never expires". Anything else is shown as the raw value.

**Truncation.**

- Names truncate to one line, with the full value in a `Tooltip` on hover and focus.
- IDs truncate in the middle (first 8 … last 6), and `InlineCopyText` copies the full value.
- Host lists show "acme.example +3 more".
- Recipient lists show the first 2 + "+{n} more".
- Webhook URLs show only `urlDisplay`.
- Error text is cut at 200 characters in tables, with the full text in the scan errors dialog or on detail.

**Deep links (`cloudflareUrl`).** Links are built server-side. Links marked "verify" are checked in phase 4
(open question 3).

| Type | URL | Source |
| --- | --- | --- |
| Account API token | `https://dash.cloudflare.com/{account_id}/api-tokens` | verify |
| User API token | `https://dash.cloudflare.com/profile/api-tokens` | Cloudflare docs ("Create token") |
| Access service token | `https://one.dash.cloudflare.com/?to=/{account_id}/access/service-auth/service-tokens` | Cloudflare docs ("Service tokens", "Go to" link with the account ID filled in), verify |
| Advanced certificate | `https://dash.cloudflare.com/{account_id}/{zone_name}/ssl-tls/edge-certificates` | Cloudflare docs ("Manage advanced certificates"), verify |
| Access application (managed OAuth, decision 61) | `https://dash.cloudflare.com/{account_id}/one/access-controls/apps/edit/{app_id}` | The current dashboard's route table (`/:accountId/one/access-controls/apps/edit/:id`), verify |

### 4.3 Data freshness

- **Scheduled scans:** Cron Trigger `0 */6 * * *` (UTC 00:00, 06:00, 12:00, 18:00, which is 7 PM, 1 AM, 7 AM, and 1 PM EST).
- **Manual scans:** "Scan now", available to any signed-in user. The handler awaits the scan and returns when it finishes, so while the browser stays connected the scan isn't limited to `waitUntil`'s 30 seconds. It also registers the same promise with `ctx.waitUntil()`, so if the browser disconnects the scan gets up to 30 more seconds to finish. The server returns `409` if a run is `running` with a fresh heartbeat (one scan at a time, of any scope).
- **Scan scopes (decision 45):** Scan now on Overview, All credentials, and Sources scans every credential (`POST /api/scans` with `{}`); those three buttons share one state. On Overview and All credentials the button reads "Scan all now" (decision 65), so it's clear it isn't scoped like a type page's "Scan now"; the stale banner's action, always a full scan, says "Scan all now" too. Scan now on a credential type page (5.13) scans only that page's credentials (`{"scope": "edge-certificates"}`): only the sources and resources that hold them are read (for example zones and certificate packs for Edge certificates), and the page's own button is the only one that shows "Scanning…". A scoped scan stores those resources and merges them into the source's coverage, recalculates the source status from it, creates alerts, and sends digests, but doesn't change the source failure streak, "Last scanned", or the member list; only full and scheduled scans do. Token usage syncs on full scans and Account API tokens scans. While any scan runs, other buttons stay "Scan now"; selecting one shows the info toast "A scan of {all credentials | edge certificates} is running. Try again when it finishes." Freshness lines: Overview, All credentials, and Sources show the last full scan; a type page shows the latest scan that covered it (`StatusResponse.pageRuns`), "Scan in progress" for its own scan, and "Scan of all credentials in progress" during a full scan. Success toast on a type page: "Scan finished. {n} {edge certificates} checked." Recent scans on Sources label scoped runs, for example "Manual · Edge certificates · alex@…".
- **Heartbeat and Interrupted:** a running scan updates `scan_runs.heartbeat_at` at least every 5 s. A `running` run whose heartbeat is more than 30 s old is shown as "Interrupted". It doesn't block new scans, and clients stop polling for it. Results it didn't finish keep their previous data (Not refreshed).
- **Last scanned** is the `finishedAt` of the latest finished run, whatever its result. It's shown in the Credentials and Sources headers with a result icon.
- **Last successful scan** is the latest run with status `succeeded` or `partial`.
- **Stale:** `now − lastSuccessfulAt > 13 h` (two missed scheduled runs plus 1 hour of grace). It shows a warning banner on Credentials, Credential detail, and Sources, and the freshness line turns into warning text with `WarningIcon`. If no run has ever succeeded but at least one has finished, `lastSuccessfulAt` is null and `stale` is false; the "No scan has succeeded yet" banner shows instead (5.1).
- **Partial:** the latest run is `partial`. Credentials whose scope failed keep their last known values, show "Not refreshed", and are never marked as removed because of a failed scan.
- **Expired API tokens:** the scanner lists account and user tokens with `include_expired=true`. Without it, an expired token disappears from the list and would be wrongly marked removed instead of Expired. The lab test returned 4 expired tokens this way. Cloudflare only returns *recently* expired tokens, so an expired token eventually drops out and is then marked removed. By then its expiry alert has already been sent.
- **Removed:** a credential is marked removed only when a **successful** scan of its scope doesn't return it, when a full scan finds that its source is no longer configured (in `SCAN_SOURCES` or, decision 56, as a dashboard source; decision 55), or right away when someone removes its dashboard source. A retired source also loses its source state and usage sync position, and the change is in `audit_log` as `source.retire` by `system`. Removed credentials disappear from the lists, stay reachable by URL for 30 days, and are then deleted. If a source comes back, its next scan restores its credentials. Alert history keeps its snapshots.
- **Client refresh:** fetch when a screen mounts, and refetch on window focus if the last fetch is more than 60 s old. While `status.running` isn't null, poll `GET /api/status` every 5 s, and refetch the screen's data when the run finishes. There is no other background polling.
- **Retention:** scan runs 90 days, alert history 365 days, removed credentials 30 days, audit log 365 days, token usage and token owners (`token_actors`) 8 days.

## 5. Screens

### 5.0 App shell

**Purpose:** Navigation, identity, and global providers for every screen.
**Primary action:** N/A: the shell only navigates.
**Secondary actions:** Switch screen, collapse the sidebar.

#### Wireframe (desktop, 1440px)

```text
┌──────────────────────┬──────────────────────────────────────────────────────────────────────────────────┐
│ ☁ Credential expiry  │                                                                                  │
│   monitor            │                                                                                  │
│ ▣ Credentials      9 │                       Screen content (ResourceListPage block                     │
│ ▢ Alert history    2 │                       or the detail layout)                                      │
│ ▢ Sources          1 │                                                                                  │
│ ▢ Notifications      │                                                                                  │
│                      │                                                                                  │
│                      │                                                                                  │
│ ──────────────────── │                                                                                  │
│ jordan.kim@example…  │                                                                                  │
│ [Admin]          [«] │                                                                                  │
└──────────────────────┴──────────────────────────────────────────────────────────────────────────────────┘
```

The Alert history and Sources counts are shown for illustration (fixtures `alerts-failed` and `partial`). In
`default`, only the Credentials count shows.

#### Mobile differences (390px)

A 48px top bar (`sticky top-0 border-b border-kumo-line`) holds `Sidebar.Trigger` (aria-label "Open navigation")
and "Credential expiry monitor". The sidebar opens as a sheet, the same way Kumo `Sidebar` behaves below
`mobileBreakpoint`. Choosing a menu item closes the sheet.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Providers | `Toasty`, `TooltipProvider`, `LinkProvider` | `LinkProvider component={RouterLink}`, where `RouterLink` is a `forwardRef` wrapper around React Router's `Link` that maps `href` to `to` | Mounted once at the root. `LinkProvider` makes `Sidebar.MenuButton href`, `Breadcrumbs.Link`, `LinkButton`, and `Banner.Action href` use client-side routing. |
| Sidebar | `Sidebar.Provider`, `Sidebar`, `Sidebar.Header`, `Sidebar.Content`, `Sidebar.Menu`, `Sidebar.MenuItem`, `Sidebar.MenuButton`, `Sidebar.Footer`, `Sidebar.Trigger`, `Sidebar.Loading` | On `Sidebar.Provider`: `variant="sidebar"`, `collapsible="icon"`, `mobileBreakpoint={768}`, `defaultOpen` (true at 1024px and wider, unless a saved choice exists). `MenuButton` with `icon`, `active`, `href`, and `tooltip` (shown when collapsed, includes the count) | `Sidebar.Loading` stands in for the menu while `/api/me` loads |
| Nav counts | `Badge` | `variant="secondary"`, `aria-hidden`, `className="ml-auto group-data-[state=collapsed]/sidebar:hidden"` | Plus sr-only text inside the button (3.1). Not `Sidebar.MenuBadge`. |
| Logo | `CloudflareLogo` | `variant="glyph"`, `height={20}` | Decorative (`aria-hidden`), next to the text "Credential expiry monitor" |
| Role | `Badge` | `variant="secondary"` | "Admin" or "Viewer" |
| Skip link | Plain `<a>` | `sr-only focus:not-sr-only` | "Skip to content", the first focusable element |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | `/api/me` pending | `Sidebar.Loading`, content area blank | (screen reader) "Loading" | `loading` |
| Empty: first run | N/A: the shell has no data of its own | — | — | — |
| Empty: no results | N/A | — | — | — |
| Error: full | `/api/me` fails (non-401) | Content area shows a `Banner` (error) | Title "Couldn't verify your access". Description "The dashboard couldn't read your Cloudflare Access identity. Reload the page. If this keeps happening, sign out of Access and sign in again." Action "Reload" | `me-error` |
| Error: partial | N/A | — | — | — |
| Stale | N/A: handled per screen | — | — | — |
| Populated | Normal | As wireframe, with only the Credentials count | — | `default` |
| Large data | Email 60+ characters, counts of 999+ | Email truncates with `Tooltip`. Counts show "99+"; the accessible name keeps the real number. | — | `large` |
| Session expired | An API call gets a redirect or non-JSON (Access sends expired sessions to its login page). The API client uses `fetch(url, { redirect: "manual" })`, so the redirect arrives as `type: "opaqueredirect"`. | `Banner variant="alert"` at the top of the content, replacing other page banners. Data already on screen stays. | Title "Your session expired". Description "Sign in again to keep using the dashboard. Scans and alerts keep running." Action "Reload" | `session-expired` |

#### Interactions

The active item comes from the route. `Sidebar.MenuButton` uses `href` with client-side routing through
`LinkProvider`, so it is a real link. Collapsing the sidebar is remembered in `localStorage`.

#### Copy

| Element | Text |
| --- | --- |
| App name | Credential expiry monitor |
| Nav items | Credentials · Alert history · Sources · Notifications |
| Roles | Admin · Viewer |
| Mobile trigger aria-label | Open navigation |
| Skip link | Skip to content |

---

### 5.1 Credentials

**Purpose:** Show every monitored credential, with the ones that need action first.
**Primary action:** Open a credential (the name link goes to Credential detail).
**Secondary actions:** Open in Cloudflare (row icon), Scan now, switch tabs, search, filter by type and scope, sort, change page.

#### Wireframe (desktop, 1440px)

```text
┌──────────────────────┬───────────────────────────────────────────────────────────────────────────────────────────┐
│ ☁ Credential expiry  │  Credentials                                                                              │
│   monitor            │  API tokens, Access service tokens, and advanced certificates across 2 Cloudflare         │
│ ▣ Credentials      9 │  accounts.                                                                                │
│ ▢ Alert history      │  ✓ Last scanned 1 hour ago · Next scan at 7:00 PM EST                                    │
│ ▢ Sources            │                                                                                           │
│ ▢ Notifications      │  ┌ Banner, only when needed: error / scan failed / stale / partial / alerts off ────────┐ │
│                      │  └──────────────────────────────────────────────────────────────────────────────────────┘ │
│                      │                                                                                           │
│                      │  [ Needs action 9 │ No expiry 14 │ Muted 3 │ All 214 ]                 [⟳ Scan all now]    │
│                      │                                                                                           │
│                      │  [⌕ Search name, ID, host, or owner           ] [Type ▾] [Scope ▾]   Clear filters        │
│                      │  ┌──────────────────────────────────────────────────────────────────────────────────────┐ │
│                      │  │ Status ▲          Name                                   Scope           Expires     Last used    │
│                      │  ├──────────────────────────────────────────────────────────────────────────────────────┤ │
│                      │  │ ⬣ Needs attention  ci-deploy-github                       NIST - Staging  in 61 days  2 hours ago  ↗ │
│                      │  │                    Access service token · 88bf3b6d…access                 Feb 9, 2027              │
│                      │  │ ⊗ Expired          terraform-staging                      NIST - Staging  3 days ago  41 days ago  ↗ │
│                      │  │                    Account API token · cfat_…a1b2                         Dec 7, 2026              │
│                      │  │ ⧗ Expiring         acme.example                           NIST - Prod…    in 6 days   —            ↗ │
│                      │  │                    Advanced certificate · 2 hosts · Le…   acme.example    Dec 16, 2026             │
│                      │  │ ⧗ Expiring         splunk-logpush                         NIST - Prod…    in 12 days  1 hour ago   ↗ │
│                      │  │                    Account API token · cfat_…9f3c                         Dec 22, 2026             │
│                      │  └──────────────────────────────────────────────────────────────────────────────────────┘ │
│                      │  Showing 1–9 of 9                                                     [« ‹  1 of 1  › »]  │
│ ──────────────────── │                                                                                           │
│ jordan.kim@example…  │                                                                                           │
│ [Admin]              │                                                                                           │
└──────────────────────┴───────────────────────────────────────────────────────────────────────────────────────────┘
```

Column widths (`Table layout="fixed"` with a `colgroup`): Status 152px · Name flexible (minimum 280px; its second line
starts with the type) · Scope 184px · Expires 168px (room for "Covered by *.example.com", decision 64) · Last used 128px · Actions 48px. The minimum total is 928px,
which fits the 940px available at 1280px (Kumo's sidebar is 260px expanded, and page padding is 80px). Below 1280px,
the Scope and Last used columns are hidden: Scope moves into the Name cell's second line ("{type} · {scope}") and the
identifier moves into the name's tooltip. That keeps Name at least 348px wide at 1024px (expanded sidebar) and 311px
at 768px (57px collapsed sidebar).

#### Mobile differences (390px)

- The `ResourceListPage` description is hidden (the block's own `md:block`), but the **freshness line stays visible**.
- **Row 1:** `Select` "View" (flex-1), with options "Needs action (9)", "No expiry (14)", "Muted (3)", "All (214)", replacing the `Tabs`, plus the `Button` "Scan all now" ("Scan now" on type pages; icon and label).
- **Row 2:** search, full width.
- **Row 3:** Type and Scope filter buttons, plus "Clear filters".
- The table becomes a card list: one `LayerCard` with divided rows. Each row is a single link to detail:

  ```text
  ┌──────────────────────────────────────┐
  │ ⊗ Expired                3 days ago  │
  │ terraform-staging                    │
  │ Account API token · NIST - Staging   │
  │ Last used 41 days ago              › │
  ├──────────────────────────────────────┤
  │ ⧗ Expiring                in 6 days  │
  │ acme.example                         │
  │ Advanced certificate · NIST - Prod…  │
  │ acme.example                       › │
  └──────────────────────────────────────┘
  ```

- "Open in Cloudflare" moves to the detail page. There is no icon button on mobile cards.
- `Pagination controls="simple"`.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Page layout | `ResourceListPage` block (`npx @cloudflare/kumo add ResourceListPage`) | `title`, `description`, no `usage` | The block has no header action slot, so Scan now goes in the tabs row |
| Freshness line | `Text` + Phosphor icon | `variant="secondary"` (default 14px size). Icons: `CheckCircleIcon` (OK), `WarningIcon` (partial or stale), `XCircleIcon` (failed), `Loader` (running) | `aria-live="polite"`. Relative time has a `Tooltip` with the absolute time. |
| Page banners | `Banner` | `variant="error"`, `"alert"`, or `"secondary"`. `title`, `description`, `action` = `Banner.Action` | At most 3, stacked `gap-3`, in the order in section 7 |
| View tabs | `Tabs` | `variant="segmented"`, controlled `value`, `onValueChange` | Labels include counts. Below 768px, replaced by `Select`. |
| Scan now | `Button` | `variant="primary"` (decision 43), `icon={ArrowsClockwiseIcon}`, `loading` and disabled while a scan of the same scope runs (decision 45) | "Scan all now" on All credentials, "Scan now" on type pages, which scan only their own credentials (decision 65) |
| Search | `InputGroup` + `InputGroup.Addon` + `InputGroup.Input` | `MagnifyingGlassIcon` addon, `size="base"`, aria-label "Search credentials" | Debounced by 200 ms. The `/` key focuses it. |
| Type, Scope, and Status filters | `DropdownMenu`, `DropdownMenu.Trigger`, `DropdownMenu.Content`, `DropdownMenu.Group`, `DropdownMenu.Label`, `DropdownMenu.CheckboxItem` | Trigger: `Button variant="secondary"` with `FunnelSimpleIcon`. `CheckboxItem closeOnClick={false}` | Scope has two groups, "Accounts" and "Users". Status shows only on the All tab. The Scope filter is hidden when there's only 1 scope. |
| Clear filters | `Button` | `variant="ghost"` | Visible only when `q`, `type`, `scope`, or `status` is set |
| Table | `LayerCard` (`className="p-0"`) + `Table`, `Table.Header`, `Table.Head`, `Table.Body`, `Table.Row`, `Table.Cell` | `layout="fixed"`, `Table.Header variant="compact"` (not `sticky`: `LayerCard` clips overflow, so a sticky header has no effect) | No row selection |
| Sortable header | `Table.Head` + `Button` | `Button variant="ghost" size="xs"` with `CaretUpIcon`, `CaretDownIcon`, or `CaretUpDownIcon` | Kumo `Table` has no built-in sorting. `aria-sort` goes on the `th`. |
| Status cell | `Badge` | Section 8 mapping, `icon` prop | `Tooltip` with `statusReason` when present |
| Name cell | `Link` (router link) + `Text` | `variant="plain"`, `truncate`. Second line: type label (`Text variant="secondary"`) · identifier (`Text variant="mono-secondary"`). | Flags: `Badge variant="secondary"` "Muted" (`BellSlashIcon`), `Badge variant="outline"` "Not refreshed" (`ClockCounterClockwiseIcon`), `Badge variant="outline"` "Scanner token" |
| Open in Cloudflare | `LinkButton` inside `Tooltip` | `href={cloudflareUrl}`, `external` (new tab with `rel="noopener noreferrer"`), `variant="ghost"`, `shape="square"`, `size="sm"`, `icon={ArrowSquareOutIcon}`, aria-label "Open {name} in the Cloudflare dashboard (opens in a new tab)" | Kumo `Button` always renders a `<button>`, so every control that navigates uses `LinkButton` |
| Loading | `SkeletonLine` (exported from `@cloudflare/kumo`, not listed by `kumo ls`) | One per cell, 8 rows | Same `colgroup`, so the layout doesn't shift |
| Empty states | `Empty` | `size="base"` (`"lg"` for first run) | — |
| Pagination | `Pagination` + `Pagination.Info` + `Pagination.Controls` | `perPage={50}`, `totalCount`, `controls="full"` (desktop) or `"simple"` (mobile) | `Pagination.Info` renders "Showing {range} of {total}", plus the over-cap note when `truncated` |
| Mobile view switch | `Select` | `aria-label="View"`, `items` with counts | — |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | First load, after waiting more than 150 ms | Tabs with `SkeletonLine` in place of counts, freshness line as a `SkeletonLine`, 8 skeleton rows using the real column widths | (screen reader) "Loading credentials" | `loading` |
| Empty: no sources | `status.sourcesConfigured = 0` | `Empty size="lg"` with `PlugsConnectedIcon`. Tabs and filters hidden. | Title "Connect a Cloudflare account to start". Description "Add a read-only scanning token as a source. Then run a scan to see your credentials here." `LinkButton` (primary) "Add source" → `/sources?add=1` | `empty-no-sources` |
| Empty: first run | Sources exist, but no finished scan | `Empty size="lg"` with `ScanIcon`. Tabs and filters hidden. | Title "No scan has run yet". Description "Scans run every 6 hours. Run the first one now to see your credentials." Button (primary) "Scan all now" ("Scan now" on type pages) | `empty` |
| Empty: nothing needs action | `view=action`, 0 rows, no filters | `Empty` with `ShieldCheckIcon` in place of the table | Title "Nothing needs action". Description "{n} {credentials | the type page's noun} are monitored, and none is expired, failing, or inside an alert threshold. Next to expire: {name}, {relative time} ({date})." With muted ones: "{n} … are monitored. Apart from {m} muted, none is expired, failing, or inside an alert threshold." With one: "1 {noun} is monitored, and it isn't expired, failing, or inside an alert threshold." (The last sentence is left out when no credential has an expiry date.) Contents: `LinkButton` (secondary) "View all {n}" (decision 66). With none monitored at all, the "No {noun} found" view instead. | `all-clear` |
| Empty: no expiry tab | `view=no-expiry`, 0 rows, no filters | `Empty` with `ShieldCheckIcon` | Title "Every credential has an expiry date". Description "Credentials without an expiry would show up here for review." | `all-clear` (with `view=no-expiry`) |
| Empty: all tab | `view=all`, 0 rows, no filters, at least one scan succeeded | `Empty` with `MagnifyingGlassIcon` in place of the table | Title "The last scan found no credentials". Description "Check that each source's token has the permissions listed in Add source." `LinkButton` "View sources" → `/sources` | `empty-scanned` |
| Empty: muted tab | `view=muted`, 0 rows, no filters | `Empty` with `BellSlashIcon` | Title "No muted credentials". Description "Muted credentials don't send alerts. Admins can mute a credential from its detail page." | `all-clear` (with `view=muted`) |
| Empty: no results | Search or filters match nothing | `Empty` with `MagnifyingGlassIcon`. Tabs stay, with filtered counts. | Title "No credentials match your filters". Description "Try a different search, or clear filters to see all {n} credentials in this view." Button "Clear filters" | `no-results` |
| Error: full | `GET /api/credentials` fails | `Banner variant="error"` where the table would be. Tabs and filters hidden. Freshness line is still shown if `/api/status` loaded. | Title "Couldn't load credentials". Description "The dashboard API returned an error ({status}). Scans and alerts keep running on their own. Try again in a moment." Action "Try again" | `error` |
| Error: partial | Latest run is `partial` | `Banner variant="alert"` above the tabs. Affected rows show "Not refreshed". | Title "Some credentials weren't refreshed". Description "{n} of {m} sources had errors in the last scan: {up to 3 labels}{, and {k} more}. Affected credentials show data from {relative time}." ("from an earlier scan" when the time isn't known.) Action "View sources" | `partial` |
| Error: last scan failed | Latest run is `failed` | `Banner variant="error"`. Every row shows "Not refreshed". | Title "The last scan failed". Description "No source could be scanned at {time}. Showing data from the last successful scan, {relative time}." Action "View sources" | `scan-failed` |
| Error: no successful scan yet | Runs exist but none succeeded (`lastSuccessfulAt` is null) | `Banner variant="error"`. Tabs and table hidden. | Title "No scan has succeeded yet". Description "Every scan so far has failed. Check Sources for the errors." Action "View sources" | `never-succeeded` |
| Stale | `status.stale = true` | `Banner variant="alert"`. Freshness line in warning style. | Title "Data is {n} hours old". Description "The last successful scan was at {absolute time}. Scans run every 6 hours, so at least 2 have been missed. Check Sources for errors, or run a scan now." Actions "Scan all now", "View sources" | `stale` |
| Alerts off | `status.enabledChannels = 0` | `Banner variant="alert"` | Title "Alerts are off". Description "No notification channel is turned on, so nobody hears about expiring credentials." Admin action `Banner.Action href="/notifications?channel=new"` "Add channel". Viewers see the description plus "Ask an admin to add a channel." and no action. | `no-channels` |
| Scan running | `status.running` isn't null | Scan now shows `loading`, label "Scanning…". Freshness line shows `Loader` + text. | Freshness line: "Scan in progress · started {relative time}". Screen reader: "Scanning. Keep this page open until it finishes." | `scan-running` |
| Scan now fails | `POST /api/scans` returns 5xx | `error` toast with a "Try again" action | "Couldn't start the scan. Try again." | `default&fail=mutations` |
| Populated | Normal | As wireframe | — | `default` |
| Large data | 600 credentials, 12 accounts, 6 users, 120-character names, 50-host certificates, every status and flag present | 50 rows per page, 12 pages. Names and scopes truncated, with `Tooltip`. The Scope menu scrolls (`max-h-80`). | — | `large` |
| Over cap | API returns `truncated: true` (more than 5,000 credentials) | A note in the pagination row, not a banner, so the 3-banner limit holds | "Showing the first 5,000 credentials. Use search or filters to narrow the list. Alerts still cover every credential." | `truncated` |
| Viewer | `role=viewer` | Same as admin. Only the "Alerts off" banner changes (no action). | — | `viewer` (combine with any fixture as `&role=viewer`) |

#### Interactions

- **Defaults:** `view=action`, `sort=urgency` (4.2), page 1.
- **Tabs:** switching tabs keeps `q`, `type`, and `scope`, clears `status`, and resets to page 1. Tab counts reflect the current search and filters, but not the tab itself. The sidebar badge always shows the unfiltered Needs action count.
- **Search:** case-insensitive substring match on name, identifier, Cloudflare ID, client ID, hosts, zone, scope label, and owner. The URL is updated with `replaceState`. `/` focuses search unless focus is already in a text field. `Esc` in the search field clears it.
- **Filters:** AND across Type, Scope, and Status; OR within one filter. Trigger labels show the selection count: "Type", "Type: 2".
- **Sort:** clicking a header sorts ascending, a second click sorts descending, and a third returns to urgency. The Status header sorts by urgency. Only one sort column at a time.
- **Rows:**
  - The name is a real link, so Cmd/Ctrl-click opens a new tab.
  - Clicking anywhere else on the row (except buttons) navigates the same way.
  - Rows get `hover:bg-kumo-tint` with no transition.
- **Open in Cloudflare:** opens in a new tab.
- **Scan now:**
  - Sends `POST /api/scans` and waits for it.
  - Success: a `success` toast "Scan finished. {n} credentials checked." If the run was partial, a `warning` toast "Scan finished with errors. {k} sources failed." with the action "View sources".
  - `409`: an `info` toast "A scan is already running. Results appear when it finishes." Polling starts.
  - Other errors: an `error` toast "Couldn't start the scan. Try again." with the action "Try again".
  - Data refetches after the scan ends.
- **Pagination:** 50 per page, client-side. All rows (up to 5,000) arrive in one response. The page is kept in the URL.
- **Optimistic updates:** none. Everything waits for the server.
- **Back navigation:** returning from detail restores the list URL, including filters and page, from history.

#### Copy

| Element | Text |
| --- | --- |
| Title | Credentials |
| Description | API tokens, Access service tokens, and advanced certificates across {n} Cloudflare accounts. (When n is 1: "in 1 Cloudflare account.") |
| Freshness, normal | Last scanned {relative time} · Next scan at {time} |
| Freshness, with errors | Last scanned {relative time} with errors · Next scan at {time} |
| Freshness, stale | Last successful scan {relative time} · Next scan at {time} |
| Freshness, running | Scan in progress · started {relative time} |
| Tabs | Needs action {n} · No expiry {n} · Muted {n} · All {n} |
| Primary button | N/A. The primary action is the row link. Header button: "Scan all now" on All credentials, "Scan now" on type pages (running: "Scanning…"; decision 65) |
| Search placeholder | Search name, ID, host, or owner |
| Filter triggers | Type · Scope · Status |
| Scope groups | Accounts · Users |
| Column headers | Status · Name · Scope · Expires · Last used · (Actions: screen-reader text "Actions") |
| Expires cell, none | No expiry |
| Last used, none | No recorded use |
| Flags | Muted · Not refreshed · Scanner token |
| Open link tooltip | Open in Cloudflare |
| Pagination info | Showing {start}–{end} of {total} |
| Clear filters | Clear filters |
| Empty state | See the states table |
| Error | See the states table |

---

### 5.2 Credential detail

**Purpose:** Give everything needed to act on one credential, including for someone arriving cold from an alert.
**Primary action:** "Open in Cloudflare" (primary `LinkButton`, opens the right dashboard page in a new tab).
**Secondary actions:** Mute alerts or Unmute (admin), copy IDs, view all of this credential's alerts.

#### Wireframe (desktop, 1440px)

```text
┌──────────────────────┬───────────────────────────────────────────────────────────────────────────────────────────┐
│ (sidebar)            │  Credentials / terraform-staging                                                          │
│                      │                                                                                           │
│                      │  terraform-staging  [⊗ Expired] [🔕 Muted]               [Unmute] [↗ Open in Cloudflare]  │
│                      │  Account API token · NIST - Staging                                                       │
│                      │                                                                                           │
│                      │  ┌ Banner (error) ─────────────────────────────────────────────────────────────────────┐  │
│                      │  │ ⊗ This token expired 3 days ago                                                     │  │
│                      │  │   Anything that uses it now gets authentication errors from the Cloudflare API.     │  │
│                      │  │   Edit the token in Cloudflare to set a new expiry date, or delete it if nothing    │  │
│                      │  │   uses it.                                                                          │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │  ┌ Banner (secondary), when muted ─────────────────────────────────────────────────────┐  │
│                      │  │ 🔕 Alerts are muted until this credential is renewed                                │  │
│                      │  │    Muted by sam.lee@example.com on Dec 9, 2026. Reason: No longer used, will be     │  │
│                      │  │    deleted. "Replaced by terraform-staging-2."                                      │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │                                                                                           │
│                      │  ┌ Expiry ────────────────────────────────┐  ┌ Details ─────────────────────────────────┐ │
│                      │  │ Expires     Dec 7, 2026, 2:00 PM EST   │  │ Token ID      ed175743…a770b0  ⧉         │ │
│                      │  │             3 days ago                 │  │ Token         cfat_…a1b2                 │ │
│                      │  │ Last used   Oct 30, 2026 (41 days ago) │  │ Account       NIST - Staging             │ │
│                      │  │ Created     Dec 7, 2025                │  │ Account ID    1dfdb7ff…01c046  ⧉         │ │
│                      │  │ Thresholds  30, 14, 7, 1 days, expiry  │  │ Owner         sam.lee@example.com        │ │
│                      │  │ Next alert  None while muted           │  │ Permissions   Workers Scripts Edit, DNS  │ │
│                      │  │                                        │  │               Edit, Zone Read +4 more ▸  │ │
│                      │  └────────────────────────────────────────┘  │ IP filter     No IP restriction          │ │
│                      │                                              │ Cloudflare    Expired                    │ │
│                      │                                              └──────────────────────────────────────────┘ │
│                      │  How to renew                                                                             │
│                      │  1. Select Open in Cloudflare. It opens Account API tokens for NIST - Staging.            │
│                      │  2. Find "terraform-staging", select Edit, and set a new end date under TTL. The token    │
│                      │     value doesn't change, so nothing else needs updating.                                 │
│                      │  3. If the token may have leaked, select Roll instead, then update everything that        │
│                      │     uses it.                                                                              │
│                      │                                                                                           │
│                      │  Alert history                                                     View all alerts ›      │
│                      │  ┌─────────────────────────────────────────────────────────────────────────────────────┐  │
│                      │  │ Sent                  Alert        Delivery                               Status    │  │
│                      │  │ Dec 7, 2026, 2:04 PM  Expired      ✓ Security team email  ✓ Splunk HEC   ✓ Sent    │  │
│                      │  │ Dec 6, 2026, 1:02 AM  1 day left   ✓ Security team email  ✕ Splunk HEC   ⚠ Partly  │  │
│                      │  │                                    HTTP 401 Unauthorized                   failed   │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────┴───────────────────────────────────────────────────────────────────────────────────────────┘
```

The wireframe shows the `detail-muted` fixture (an expired, muted account token).

The Details card changes by type:

- **User token:** Token ID, Token, Owner (with the note "Only the owner can change this token").
- **Service token:** Token ID, Client ID (copyable), Account, Duration, Tags, Cloudflare status.
- **Certificate:** Pack ID, Zone, Hosts (first 10 + `Collapsible`), Validity, Certificate authority, Validation method, Cloudflare status, and a `Table` of certificates (Signature · Expires · Status).

#### Mobile differences (390px)

- The header stacks: title, then badges, then the type and scope line.
- Actions sit in a row below the header: "Open in Cloudflare" (primary, flex-1), then "Mute" (secondary).
- The Expiry and Details cards stack in one column. Description lists switch to label-above-value.
- Alert history becomes a divided card list: time and status on line 1, alert on line 2, delivery lines below.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Breadcrumbs | `Breadcrumbs`, `Breadcrumbs.Link`, `Breadcrumbs.Separator`, `Breadcrumbs.Current` | `size="base"`. `Breadcrumbs.Current loading` while loading | The `PageHeader` block isn't used: it can't hold status badges beside the title, and it only renders actions when it has tabs |
| Page container and title | Plain elements matching the `ResourceListPage` block | Wrapper: `bg-kumo-overlay`, `mx-auto max-w-[1400px] p-6 md:p-8 lg:px-10 lg:py-9`. h1: `font-heading text-3xl font-semibold` | Same container and h1 size as the list pages. The title wraps (`break-words`), no truncation. |
| Status and flags | `Badge` | Section 8 | — |
| Actions | `LinkButton`, `Button` | Primary: `LinkButton` with `href={cloudflareUrl}`, `external`, `variant="primary"`, `icon={ArrowSquareOutIcon}`. Mute (`Button`): `variant="secondary"`, `icon={BellSlashIcon}`. Unmute: `variant="secondary"`, `icon={BellIcon}`. | The header shows Mute or Unmute, never both. Hidden for viewers and for removed credentials. |
| Status banner | `Banner` | Variant by status (table below). `title`, `description`, optional `action` | One status banner, plus optional muted, not-refreshed, and stale banners |
| Cards | `LayerCard` ×2 in a plain `div` with `grid gap-6 lg:grid-cols-2` | Two columns at 1024px and up, one column below. `className="px-5 py-4"` | Not nested. Kumo `Grid` isn't used because its 2-column variant switches at 768px. |
| Field lists | Semantic `<dl>` with `Text` | Labels `variant="secondary"`, values `variant="body"` | — |
| IDs | `InlineCopyText` | `variant="mono-secondary"`, `value` = full ID | Built-in copy feedback |
| Overflow lists | `Collapsible.Root`, `Collapsible.DefaultTrigger`, `Collapsible.DefaultPanel` | — | Permissions and hosts |
| Certificate table | `Table` | `Table.Header variant="compact"` | Certificates only |
| How to renew | `Text as="h2" variant="heading"` + `<ol>` | 14px body | The leak report link uses `Link` + `Link.ExternalIcon` |
| Alert history | `LayerCard` + `Table` | `Table.Header variant="compact"` | Last 20. "View all alerts" → `/alerts?credential={id}` |
| Section empty | `Empty` | `size="sm"` | "No alerts sent for this credential yet." |
| Loading | `SkeletonLine` | Title (one line, about 240px), 6 per card | — |

**Status banner copy.** `{duration}` is the humanized service token duration. `{window}` is the certificate's
renewal window in days.

| Status · type | Banner variant + icon | Title | Description |
| --- | --- | --- | --- |
| Expired · API token | `error`, `XCircleIcon` | This token expired {relative time} | Anything that uses it now gets authentication errors from the Cloudflare API. Edit the token in Cloudflare to set a new expiry date, or delete it if nothing uses it. |
| Expired · service token | `error`, `XCircleIcon` | This service token expired {relative time} | Services that send it can no longer reach Access applications. Refresh it in Zero Trust to restart its {duration} lifetime. The Client ID and secret stay the same. |
| Expired · certificate | `error`, `XCircleIcon` | This certificate expired {relative time} | Visitors to {first host}{ and {n} more hosts} may see certificate errors unless another certificate covers them. Check the certificate in Edge Certificates. |
| Expiring · API token | `alert`, `HourglassMediumIcon` | This token expires {relative time} | Set a new expiry date before {date}. If the token may have leaked, roll it instead. |
| Expiring · service token | `alert`, `HourglassMediumIcon` | This service token expires {relative time} | Refresh it in Zero Trust before {date} to restart its {duration} lifetime. Nothing else changes. |
| Expiring · certificate | `alert`, `HourglassMediumIcon` | This certificate hasn't renewed and expires {relative time} | Cloudflare started trying to renew it {window} days before expiry. Check its validation status in Edge Certificates. |
| Needs attention · leak | `error`, `WarningOctagonIcon` | Cloudflare turned off this service token after a leak report | {reporter} reported the Client Secret as leaked {relative time}. Rotate the secret, update the services that use it, then turn the token back on. Action: `Link` "View leak report" (external). |
| Needs attention · certificate | `error`, `WarningOctagonIcon` | Certificate renewal is failing | Cloudflare status: {pack status}. {first validation error, if any}. Fix validation in Edge Certificates before {expiry date}. |
| Renewing · certificate | `default`, `ArrowsClockwiseIcon` | Cloudflare is renewing this certificate | Renewal started {window} days before expiry. No action is needed unless it still hasn't renewed on {date of first effective threshold}. |
| No expiry | `alert`, `InfinityIcon` | This {type label in lowercase} never expires | Credentials without an expiry stay valid until someone deletes them. Set an expiry date in Cloudflare, or mute this credential if it's an approved exception. |
| Disabled | `secondary`, `ProhibitIcon` | This {type label in lowercase} is turned off in Cloudflare | It can't be used, so it doesn't send alerts. |
| Removed | `secondary`, `TrashIcon` | This credential no longer exists in Cloudflare | It wasn't found in the scan on {date}. It stays here until {date + 30 days} so links from alerts keep working. |
| Removed, source removed (decision 55) | `secondary`, `TrashIcon` | This credential isn't monitored anymore | Its source was removed from the monitor on {date}, so it's no longer scanned or alerted on. It stays here until {date + 30 days} so links from alerts keep working. If the source is added back, its next scan restores it. |
| OK | None | — | — |
| Muted (extra banner) | `secondary`, `BellSlashIcon` | Alerts are muted {until this credential is renewed / until {date}} | Muted by {email} on {date}. Reason: {reason label}. {"note"}. No action: Unmute is in the header. |
| Not refreshed (extra banner) | `alert`, `ClockCounterClockwiseIcon` | This credential wasn't refreshed in the last scan | {source label} failed at {time}: {error}. The details below are from {relative time}. Action: "View sources" |

**How to renew (per type).**

| Type | Steps |
| --- | --- |
| Account API token | 1. Select Open in Cloudflare. It opens Account API tokens for {account}. (In the newer Settings view: Manage account > Settings > Account API tokens.) 2. Find "{name}", select Edit, and set a new end date under TTL. The token value doesn't change, so nothing else needs updating. 3. If the token may have leaked, select Roll instead, then update everything that uses it. |
| User API token | 1. Only {owner} can change this token. If that isn't you, send them this page. 2. In Cloudflare, go to My Profile > API Tokens, find "{name}", select Edit, and set a new end date under TTL. 3. If the token may have leaked, select Roll instead, then update everything that uses it. |
| Access service token | 1. Select Open in Cloudflare. It opens Zero Trust > Access controls > Service credentials > Service Tokens. 2. Find "{name}" and refresh it. The expiry resets to now plus {duration}. The Client ID and secret don't change. 3. To change how long it lasts, select Edit and choose a new duration instead. |
| Edge certificate never issued (decision 64) | Heading "What to do". Covered: 1. Nothing is broken: visitors to {hosts} get the certificate for {patterns} (linked to its credential when the monitor has it), valid until {date}. 2. To clean up, select Open in Cloudflare and delete this certificate in Edge Certificates for {zone}. If it's a Total TLS certificate, deleting it opts this hostname out of Total TLS for good, even if you re-create its DNS record. That's fine while {the covering certificate} covers it. 3. If that certificate stops covering these hostnames, this one needs action again and the monitor alerts. Not covered: 1. Select Open in Cloudflare to see its validation records in Edge Certificates for {zone}. Then, by validation method: HTTP, "{hosts} must be proxied and reach Cloudflare over HTTP"; TXT, "add the TXT records shown there to DNS"; unknown, both. 2. Then restart validation with the API, because the dashboard has no retry button. How to restart validation ↗ 3. If nothing needs it, delete it in Edge Certificates instead. |
| Advanced certificate | 1. Cloudflare renews this certificate automatically, starting {window} days before it expires. 2. If it hasn't renewed, select Open in Cloudflare to see its status and validation records in Edge Certificates for {zone}. 3. If the status is "Validation timed out", restart validation with the API, because the dashboard has no retry button. `Link` "How to restart validation" → <https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/manage-certificates/#restart-validation> |

**Usage** (API tokens only, after the Expiry and Details cards, decision 37): heading "Usage", subtitle "Last 7 days, from the account audit logs. Updated at each scan, through {time}." A `LayerCard` with "{n} requests from {n} IP addresses · {n} failed requests · Clients: …" and an hourly bar chart (failed requests in the danger color, peak label, day labels, an sr-only table of daily totals). Then "IP addresses" (IP with `InlineCopyText`, Network badge, Client, Requests, Last seen) and "Recent requests" (Time, action + method and path, Status, Source, Ray ID with `InlineCopyText`; up to 25). Mobile: divided card lists. Unavailable: `Banner variant="secondary"` "Usage isn't available" with the permission to add. No requests: `Empty` "No API requests with this token in the last 7 days". The Details card also shows "Modified", and account tokens' "Owner" is labeled "Created by", matching the dashboard.

**Next alert** (Expiry card), checked in this order:

1. "None. This credential no longer exists in Cloudflare." when removed, or "None. Its source was removed from the monitor." when its source was removed (decision 55).
2. "None while muted" when muted.
3. "None. Turned-off credentials don't alert." when disabled, including a leaked service token that Cloudflare turned off.
4. "None. Expiry alert sent {date}." after the expiry alert.
5. "None while another certificate covers its hostnames." for a covered certificate. For a never-issued one that needs attention, "None. Needs attention alert sent {date}." or "A needs attention alert at the next scan."; while it's being issued, "None until a certificate is issued." (decision 64).
6. "None. Credentials without an expiry don't alert." for No expiry.
7. "{relative time} ({threshold} days left)" for the next threshold still ahead.

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | First load | Breadcrumb current item loading, `SkeletonLine` for title and type line, 2 cards with 6 skeleton rows each, actions hidden | (screen reader) "Loading credential" | `loading` |
| Empty: first run | N/A: a detail page always shows one credential | — | — | — |
| Empty: not found | `404` | `Empty size="lg"` with `MagnifyingGlassIcon`. Breadcrumbs show "Credentials / Not found". | Title "Credential not found". Description "It may have been removed from Cloudflare more than 30 days ago, or the link is incomplete." `LinkButton` "Back to credentials" → `/` | `detail-not-found` |
| Empty: no alerts yet | `alerts` is empty | `Empty size="sm"` in the Alert history section | Title "No alerts sent for this credential yet" | `detail-no-expiry` |
| Error: full | `GET /api/credentials/:id` returns `5xx` | Breadcrumbs, then `Banner variant="error"` | Title "Couldn't load this credential". Description "The dashboard API returned an error ({status}). Try again in a moment." Action "Try again" | `error` |
| Error: partial | `notRefreshed = true` | Not-refreshed banner (alert) above the cards | See the banner table | `detail-not-refreshed` |
| Stale | `status.stale = true` | Same stale banner as 5.1, above the status banner | Same as 5.1 | `stale` |
| Populated: account token expiring | Normal | Expiry and Details cards as wireframe, with an Expiring banner and no muted banner | — | `default` |
| Populated: user token | — | Owner row with the note "Only the owner can change this token" | — | `detail-user-token` |
| Populated: service token | — | Client ID, Duration, Tags | — | `detail-service-token` |
| Populated: certificate | — | Hosts, CA, validity, certificate table | — | `detail-certificate` |
| Expired | — | Error banner | — | `detail-expired` |
| Leak reported | — | Error banner with the leak report link | — | `detail-leaked` |
| Certificate renewal failing | — | Error banner with validation errors | — | `detail-cert-failing` |
| Certificate never issued (decision 64) | Timed out, no certificate, nothing covers it | Error banner "Cloudflare never issued this certificate"; Expires "Not issued" / "Validation timed out"; "No certificates issued" | Description "Cloudflare status: validation timed out. {hosts} doesn't get a certificate from it, and no other certificate in the zone covers it. Fix its validation, or delete it if you don't need it." | `detail-cert-never-issued` |
| Certificate covered (decision 64) | Timed out, another active certificate covers its hostnames | OK badge; info banner "Covered by another certificate"; Details row "Covered by" (link to that credential, "Valid until {date}") | Description "Cloudflare never issued this certificate (validation timed out), but visitors to {hosts} get the certificate for {patterns}, valid until {date}. It doesn't need action while that certificate covers it." | `detail-cert-covered` |
| Renewing | — | Info banner | — | `detail-renewing` |
| No expiry | — | Alert banner, empty alert history | — | `detail-no-expiry` |
| Disabled | — | Secondary banner | — | `detail-disabled` |
| Muted | — | As wireframe: Muted badge, muted banner, Unmute in the header | — | `detail-muted` |
| Unmute fails | `DELETE` returns 5xx | `error` toast with a "Try again" action | "Couldn't unmute {name}. Try again." | `detail-muted&fail=mutations` |
| Removed | `removedAt` set | Removed badge plus banner. "Open in Cloudflare" becomes `secondary`. Mute is hidden. | See the banner table | `detail-removed` |
| Removed, source removed | `removedReason = "source_removed"` | As Removed, with the "isn't monitored anymore" banner. Usage says "Its source was removed from the monitor, so usage isn't read anymore." | See the banner table | `detail-source-removed` |
| Large data | Token: 120-character name, 30 permission groups, 40 alerts. Certificate: 120-character name, 50 hosts. | Title wraps. Hosts and permissions collapse. Alert history shows 20 rows plus "View all 40 alerts". | — | `large` at `/credentials/crd_large_token` and `/credentials/crd_large_cert` |
| Viewer | `role=viewer` | No Mute or Unmute button. | — | `detail-muted&role=viewer` |

#### Interactions

- **Open in Cloudflare:** opens a new tab. The detail page stays as it was.
- **Mute:** opens the Mute dialog (5.6). The URL gets `?mute=1`.
- **Unmute:** `DELETE /api/credentials/:id/mute`. The button shows `loading`.
  - Success: toast "Alerts are back on for {name}."
  - Failure: `error` toast "Couldn't unmute {name}. Try again." with the action "Try again".
- **No optimistic updates:** the page waits for the server.
- **Breadcrumb "Credentials":** returns to the last list URL from session history, or `/` if there isn't one.
- **"View all alerts":** goes to `/alerts?credential={id}`.

#### Copy

| Element | Text |
| --- | --- |
| Title | {credential name} |
| Description | {Type label} · {Scope label}{ · {zone}} |
| Primary button | Open in Cloudflare |
| Secondary buttons | Mute · Unmute |
| Card headings | Expiry · Details |
| Expiry labels | Expires · Last used · Created · Thresholds · Next alert |
| Details labels | Token ID · Token · Client ID · Pack ID · Account · Account ID · Zone · Owner · Permissions · IP filter · Duration · Tags · Hosts · Validity · Certificate authority · Validation method · Cloudflare status |
| Section headings | How to renew · Alert history · Certificates |
| Alert history columns | Sent · Alert · Delivery · Status |
| Empty state | No alerts sent for this credential yet |
| Error | Couldn't load this credential |

---

### 5.3 Alert history

**Purpose:** Prove that alerts went out, and show exactly which deliveries failed and why.
**Primary action:** "Retry failed deliveries" (admin, shown only when at least 1 delivery has failed).
**Secondary actions:** Filter by status and channel, search, open a credential, go to Notifications.

#### Wireframe (desktop, 1440px)

```text
┌──────────────────────┬───────────────────────────────────────────────────────────────────────────────────────────┐
│ (sidebar)            │  Alert history                                                                            │
│                      │  Every alert the scanner sent, and whether each channel received it. Kept for 365 days.   │
│                      │                                                                                           │
│                      │  ┌ Banner (alert), when failures exist ────────────────────────────────────────────────┐  │
│                      │  │ ⚠ 2 alerts didn't reach every channel                       [View notification ch…] │  │
│                      │  │   Failed deliveries retry at the next scan (7:00 PM EST) for up to 7 days.          │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │                                                                                           │
│                      │  [⌕ Search credential or source       ] [Status: All ▾] [Channel: All ▾]   [Retry failed deliveries] │
│                      │  ┌─────────────────────────────────────────────────────────────────────────────────────┐  │
│                      │  │ Time                  Credential              Alert        Delivery                     Status        │
│                      │  ├─────────────────────────────────────────────────────────────────────────────────────┤  │
│                      │  │ Dec 10, 2026, 7:00 AM terraform-staging       Expired      ✓ Security team email        ✓ Sent        │
│                      │  │                       Account API token ·…                 ✓ Splunk HEC                               │
│                      │  │ Dec 10, 2026, 7:00 AM acme.example            7 days left  ✓ Security team email        ⚠ Partly      │
│                      │  │                       Advanced certificate ·…              ✕ Splunk HEC                    failed     │
│                      │  │                                                              HTTP 401 Unauthorized                    │
│                      │  │ Dec 10, 2026, 1:00 AM Source: NIST - Staging  Source       ✕ Security team email        ✕ Failed      │
│                      │  │                       Account source          failing      Email Service: E_SENDER…     Retrying at   │
│                      │  │                                                                                         7:00 PM EST   │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │  Showing 1–50 of 312                                                [« ‹  1 of 7  › »]    │
└──────────────────────┴───────────────────────────────────────────────────────────────────────────────────────────┘
```

The wireframe shows the `alerts-failed` fixture.

Columns: Time 184px · Credential flexible · Alert 128px · Delivery 304px · Status 144px.

#### Mobile differences (390px)

- The filters stack: search full width, then Status and Channel `Select`s side by side.
- "Retry failed deliveries" is a full-width button under the banner.
- Rows become a divided card list: status badge and time on line 1, credential name on line 2, the alert, then one line per channel with any error text.
- `Pagination controls="simple"`.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Page layout | `ResourceListPage` block | `title`, `description` | — |
| Failure banner | `Banner` | `variant="alert"`, `icon={<WarningIcon />}`, action `Banner.Action href="/notifications"` "View notification channels" | Only when `failedCount > 0` |
| Search | `InputGroup` + `InputGroup.Addon` + `InputGroup.Input` | aria-label "Search alerts" | Server-side, debounced by 300 ms |
| Status filter | `Select` | `aria-label="Status"`, `items`: All, Failed, Partly failed, Sent, Pending, Skipped | Default "All" (excludes Skipped) |
| Channel filter | `Select` | `aria-label="Channel"`, `items`: All channels + each channel from `AlertsResponse.channels` (deleted channels included, with " (deleted)") | — |
| Retry | `Button` | `variant="primary"`, `icon={ArrowsClockwiseIcon}`, `loading` | Admin only, visible when `failedCount > 0` |
| Table | `LayerCard className="p-0"` + `Table` | `layout="fixed"`, `Table.Header variant="compact"` (not `sticky`: `LayerCard` clips overflow, so a sticky header has no effect) | No sorting (newest first) |
| Credential filter | `Button` | `variant="secondary"`. Children: the label "Credential: {name}", then `<XIcon aria-hidden />` (Kumo's `icon` prop renders before the label). aria-label "Clear credential filter" | Shown only when `credential` is set (from "View all alerts" on detail) |
| Credential cell | `Link` + `Text variant="secondary"` | — | A removed credential still links to detail (which shows "Removed"). Source alerts link to `/sources`. |
| Delivery cell | One line per channel: icon (`CheckCircleIcon` / `XCircleIcon` / `ClockIcon`) + `Text` | Error text `Text variant="error"` under the failed channel | Text says "Sent", "Failed", or "Pending" for screen readers, not just the icon |
| Status cell | `Badge` | Section 8 (alert statuses) | Failed and partly failed rows add "Retrying at {time}" (`Text variant="secondary"`) when a retry is due |
| Empty | `Empty` | `size="base"` | — |
| Pagination | `Pagination` | `perPage={50}`, `totalCount` from the server | — |
| Loading | `SkeletonLine` | 8 rows | — |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | First load | 8 skeleton rows, filters disabled | (screen reader) "Loading alert history" | `loading` |
| Empty: first run | No alerts at all | `Empty` with `BellIcon` | Title "No alerts yet". Description "Alerts appear here when a credential crosses a threshold, expires, or needs attention." Contents: `Link` "View thresholds" → `/notifications` | `empty` |
| Empty: no results | Filters or search match nothing | `Empty` with `MagnifyingGlassIcon` | Title "No alerts match your filters". Button "Clear filters" | `no-results` |
| Error: full | `GET /api/alerts` fails | `Banner variant="error"` in place of the table | Title "Couldn't load alert history". Description "The dashboard API returned an error ({status}). Alerts are still being sent. Try again in a moment." Action "Try again" | `error` |
| Error: partial | N/A: alert history is read from D1 in one query. Source failures show on Sources. | — | — | — |
| Stale | N/A: history doesn't go stale. The stale banner belongs to Credentials and Sources. | — | — | — |
| Failures present | `failedCount > 0` | Banner, plus the Retry button (admin) | Banner title "{n} alerts didn't reach every channel" (when n is 1: "1 alert didn't reach every channel"). Description "Failed deliveries retry at the next scan ({time}) for up to 7 days. Fix the channel in Notifications, then retry now." | `alerts-failed` |
| Populated | Normal | As wireframe, without the banner, the Retry button, or failed rows | — | `default` |
| Large data | 2,000 alerts, 20 channels (a row with 20 delivery lines), long names | Server pagination, 40 pages. The delivery cell shows up to 5 channels, then a `Collapsible` "Show {n} more channels". | — | `large` |
| Viewer | `role=viewer` | No Retry button. The banner description ends with "Ask an admin to retry." instead of "then retry now." | — | `alerts-failed&role=viewer` |
| Retry fails | `POST /api/alerts/retry` returns 5xx | `error` toast | "Couldn't retry deliveries. Try again." | `alerts-failed&fail=mutations` |

#### Interactions

- Sorted newest first, 50 per page, with server-side filtering and pagination.
- Filters combine with AND. Changing a filter resets to page 1.
- The default "All" excludes Skipped rows (superseded or renewed). Choose "Skipped" to see them, with the reason in the Alert cell's second line: "Superseded by 7 days left", "Credential renewed before delivery". Deliveries that gave up after 7 days stay Failed, with the error "Gave up after 7 days".
- **Credential filter:** `credential` (set by "View all alerts" on detail) shows only that credential's alerts, including after the credential is removed. It combines with the other filters, and the chip clears it.
- **Retry failed deliveries:** `POST /api/alerts/retry` retries every failed delivery that is less than 7 days old.
  - Success: toast "Retried {n} deliveries: {sent} sent."
  - Some failed: `warning` toast "Retried {n} deliveries: {sent} sent, {failed} failed. See the errors below."
  - Error: `error` toast "Couldn't retry deliveries. Try again."
  - The list refetches afterwards.

#### Copy

| Element | Text |
| --- | --- |
| Title | Alert history |
| Description | Every alert the scanner sent, and whether each channel received it. Kept for 365 days. |
| Primary button | Retry failed deliveries |
| Search placeholder | Search credential or source |
| Filter labels | Status · Channel |
| Status options | All · Failed · Partly failed · Sent · Pending · Skipped |
| Columns | Time · Credential · Alert · Delivery · Status |
| Alert labels | {n} days left · 1 day left · Expired · Leak reported · Renewal failing · Source failing |
| Empty state | No alerts yet |
| Error | Couldn't load alert history |

---

### 5.4 Sources

**Purpose:** Prove what the scanner can see. Show each scanning token's health and expiry, user-token coverage, API
tokens in the audit logs that no source sees (decision 57), and recent scans. Access applications with managed OAuth
(decision 61) moved to the OAuth page (5.15, decision 63).
**Primary action:** "Add source" for admins, "Add your user API token" for viewers who don't have one yet (opens 5.8).
**Secondary actions:** Scan now, view a run's errors, copy secret names, replace or remove a dashboard user token
(owner or admin, decision 56), "Add your token" from the coverage banner or the unknown tokens table.

#### Wireframe (desktop, 1440px)

```text
┌──────────────────────┬───────────────────────────────────────────────────────────────────────────────────────────┐
│ (sidebar)            │  Sources                                                                                  │
│                      │  Read-only Cloudflare API tokens the scanner uses. They're stored as Worker secrets and   │
│                      │  never shown here.                                                                        │
│                      │  ⚠ Last scanned 1 hour ago with errors · Next scan at 7:00 PM EST · Every 6 hours        │
│                      │                                                                                           │
│                      │  ┌ Banner (alert) ─────────────────────────────────────────────────────────────────────┐  │
│                      │  │ ⚠ 1 source has scan errors                                                          │  │
│                      │  │   NIST - Staging: Account API tokens failed in the last 2 scans. Those credentials  │  │
│                      │  │   aren't being refreshed.                                                           │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │                                                       [⟳ Scan now]  [+ Add source]        │
│                      │  ┌─────────────────────────────────────────────────────────────────────────────────────┐  │
│                      │  │ Source                  Covers                                Last result       Token expires   │
│                      │  ├─────────────────────────────────────────────────────────────────────────────────────┤  │
│                      │  │ NIST - Production       ✓ Account API tokens · 42             ✓ OK              in 300 days     │
│                      │  │ SCAN_TOKEN_PROD ⧉       ✓ Access service tokens · 18          2 hours ago       Oct 6, 2027     │
│                      │  │ Account                 ✓ Advanced certificates · 28 of 28 zones                                │
│                      │  │ NIST - Staging          ✕ Account API tokens                  ⚠ Partly failing  ⧗ in 12 days    │
│                      │  │ SCAN_TOKEN_STAGING ⧉    ✓ Access service tokens · 9           HTTP 403. Add Account API Tokens  │
│                      │  │ Account                 ✓ Advanced certificates · 6 of 6      Read to SCAN_TOKEN_STAGING.       │
│                      │  │ jordan.kim@example.com  ✓ User API tokens · 3                 ✓ OK              ∞ No expiry     │
│                      │  │ SCAN_TOKEN_USER_JKIM⧉                                         2 hours ago                       │
│                      │  │ User                                                                                            │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │                                                                                           │
│                      │  User API token coverage                                                                  │
│                      │  Cloudflare only shows a user's API tokens to that user, so each person has to add       │
│                      │  their own read-only token. Tokens created by members who aren't covered aren't           │
│                      │  monitored.                                                                               │
│                      │  Members covered 2 of 54  ███░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░                 │
│                      │  Covered: jordan.kim@example.com, sam.lee@example.com                                     │
│                      │  ▸ Show 52 members without coverage                                                       │
│                      │                                                                                           │
│                      │  Recent scans                                                                             │
│                      │  ┌─────────────────────────────────────────────────────────────────────────────────────┐  │
│                      │  │ Started                Trigger                      Duration  Result            Found  Alerts      │
│                      │  │ Dec 10, 2026, 12:00 PM Scheduled                    6 s       ⚠ Completed with  214    2   [View errors] │
│                      │  │                                                               errors                                 │
│                      │  │ Dec 10, 2026, 9:41 AM  Manual · sam.lee@example.com 5 s       ✓ Succeeded       214    0           │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────┴───────────────────────────────────────────────────────────────────────────────────────────┘
```

The wireframe shows the `partial` fixture.

Each source's own scanning token also appears in the Credentials list with the "Scanner token" flag. Its expiry
follows the normal thresholds, so the dashboard warns before its own access expires.

**Dashboard user tokens (decision 56).** A user token added on this page shows the owner's email, then "Added here,
{date}" (or "Added here by {email}, {date}" when an admin added it) instead of a secret name, then "User", then
"Replace token" (`secondary`, `sm`) and "Remove" (`secondary-destructive`, `sm`) when the signed-in user owns it or is
an admin. The buttons' accessible names include the owner ("Replace {email}'s token").

**"Your user API tokens aren't monitored."** In the coverage section, when no user source has the signed-in user's
email: an `ActionBanner variant="secondary"` with `UserIcon`, description "Add a read-only user API token, and you'll
get reminders before your own tokens expire. It takes about two minutes." and action "Add your token" (`?add=user`).

**Tokens in the audit logs that aren't monitored (decision 57)**, between coverage and Recent scans:

```text
│  Tokens in the audit logs that aren't monitored                                                                    │
│  API tokens that made requests in the monitored accounts in the last 7 days, but that no source can see. A user   │
│  token stays here until its owner adds a token; an account token shows up when an account source can't list it.   │
│  ┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────┐  │
│  │ Token                    Owner                    Accounts         Requests  Last used       What to do        │
│  │ jordan-laptop-terraform  jordan.kim@example.com   Acme - Production  214     2 hours ago     Ask jordan.kim@…  │
│  │ 7d2f00ae…f5 ⧉                                                                198.51.100.23 · to add their user │
│  │                                                                              Terraform       API token here.   │
│  │ Unnamed token            Account token            Acme - Staging   1,180     5 hours ago     Add Account API   │
│  │ 7e4af3ca…b7 ⧉                                                                192.0.2.10 · Go Tokens Read to …  │
│  └──────────────────────────────────────────────────────────────────────────────────────────────────────────────┘  │
```

"What to do", first match wins: the owner already has a user source → "Shows up after the next scan of {email}'s
tokens. If it doesn't, check their source above."; the owner is the signed-in user → button "Add your token"; a user
token → "Ask {email} to add their user API token on this page."; an account token → "Add Account API Tokens Read to
this account's source, or check whether the token was deleted."; otherwise "Look this token up in the account's audit
logs."

#### Mobile differences (390px)

- The two buttons sit full-width side by side under the banner.
- The sources table becomes cards: label and status badge, secret name, a coverage list, token expiry, and the error and hint text.
- The coverage `Meter` stays full width. Covered and uncovered emails wrap as a list.
- Recent scans become cards: started time and result, trigger, found and alerts, and "View errors".
- Below 1280px, the unknown tokens table becomes cards (its columns don't fit narrower; UI review 2026-12-17).

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Page layout | `ResourceListPage` block | `title`, `description` | — |
| Freshness line | Same as 5.1, plus " · Every 6 hours" | — | — |
| Banners | `Banner` | `variant="alert"` (failing source, stale), `"error"` (all sources failing), `"secondary"` (member list unavailable) | — |
| Actions | `Button` ×2 | "Scan now": `variant="primary"`, `icon={ArrowsClockwiseIcon}` (decision 43; scans every credential). "Add source": `variant="secondary"`, `icon={PlusIcon}` | — |
| Sources table | `LayerCard className="p-0"` + `Table` | `Table.Header variant="compact"` | Columns: Source 240px · Covers flexible · Last result 280px · Token expires 160px |
| Secret name | `InlineCopyText` | `variant="mono-secondary"` | — |
| Kind | `Text` | `variant="secondary"` | "Account" or "User" |
| Coverage lines | Icon + `Text` | `CheckCircleIcon` or `XCircleIcon`, with screen-reader text "OK" or "Failed" | — |
| Source status | `Badge` | Section 8 (sources) | Error message as `Text variant="error"`, then the hint as `Text variant="secondary"`. When failures repeat: "Failed {n} scans in a row". |
| Token expiry | `Badge` (only when Expiring, Expired, or No expiry) + `Text` | Same mapping as credentials | Links to that credential's detail when matched |
| Coverage heading | `Text as="h2" variant="heading"` | — | — |
| Coverage meter | `Meter` | `label="Members covered"`, `value={covered}`, `max={total}`, `customValue="{covered} of {total}"`, `showValue` | Hidden when `available=false` |
| Uncovered list | `Collapsible.Root` + `Collapsible.DefaultTrigger` + `Collapsible.DefaultPanel` | — | Up to 1,000 emails in a CSS multi-column list. When truncated: "and {n} more". |
| Your token banner | `ActionBanner` (`Banner`) | `variant="secondary"`, `icon={UserIcon}`, `Banner.Action variant="secondary"` | Only when the signed-in user has no user source |
| Replace / Remove | `Button` ×2 | `size="sm"`; `variant="secondary"` and `"secondary-destructive"` | Dashboard sources the user owns, or every dashboard source for admins. Remove opens a `LayerDialog.Alert` (title "Stop monitoring your user API tokens?" for your own, otherwise "Stop monitoring {email}'s user API tokens?"; action "Remove token", `destructive`). The description says the token stays in Cloudflare: for your own, "delete it in My Profile > API Tokens if nothing else uses it"; for someone else's, "only {email} can delete it there". |
| Unknown tokens | `LayerCard className="p-0"` + `Table layout="fixed" className="min-w-[920px]"` in an `overflow-x-auto` wrapper (cards below 1280px) | `Table.Header variant="compact"`, cells `align-top` | Columns: Token 190px · Owner 170px · Accounts 140px (one account per line) · Requests 80px · Last used 140px (time, then IP and client on their own lines) · What to do flexible. Token names, emails, and IPs wrap (`wrap-anywhere`) instead of truncating. Token ID as `InlineCopyText`. The first 10 rows are shown, then "Show all {n} tokens" (`Button variant="secondary"`). For viewers, the account-token action reads "An admin can check this account's source, or whether the token was deleted." |
| Unknown tokens, none | `Empty` | `size="sm"`, `ShieldCheckIcon` | "Every API token used in the last 7 days is monitored" |
| Unknown tokens, unavailable | `Banner` | `variant="secondary"` | "Can't check the audit logs" |
| Recent scans | `LayerCard className="p-0"` + `Table` | `Table.Header variant="compact"` | Last 20 runs |
| View errors | `Button` | `variant="ghost"`, `size="sm"` | Opens the scan errors dialog (5.7), sets `?run=` |
| Running row | `Badge` "Running" + `Loader` | `Loader` small, `aria-hidden` | — |

**Error hints** (server-generated, shown under the source and in the scan errors dialog):

| Cause | Hint |
| --- | --- |
| Secret missing | Run `npx wrangler secret put {secret} --name {worker name}`. |
| 401 | The token is invalid or expired. Create a new token, then run `npx wrangler secret put {secret} --name {worker name}`. Dashboard sources: "The token is invalid or expired. Create a new user API token, then select Replace token here." |
| 403 on User API tokens or User details (user sources) | Edit {secret}'s token (dashboard sources: "the token") in My Profile > API Tokens and set {API Tokens or User Details} to Read in its User policy, then select Continue to summary and Update token. The token value doesn't change. Then select Scan now. |
| 403 on another resource | Add {permission name} to {secret}. Dashboard sources: "Add {permission name} to the token in My Profile > API Tokens." |
| 429 | Cloudflare rate-limited this scan. The next scan retries automatically. |
| 5xx or timeout | The Cloudflare API returned an error. The next scan retries automatically. |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | First load | Skeleton rows in both tables, `SkeletonLine` for the meter | (screen reader) "Loading sources" | `loading` |
| Empty: first run (no sources) | `sources.length = 0` | `Empty size="lg"` with `PlugsConnectedIcon`. Coverage and scans hidden. | Title "No sources configured". Description "The scanner needs at least one read-only Cloudflare API token. An account token takes a few minutes and a deploy; a user token can be pasted here." Button (primary) "Add source" | `empty-no-sources` |
| Empty: never scanned | Sources exist, no runs | Sources table rows show "Not scanned yet". Recent scans shows `Empty size="sm"`. | Title "No scans yet". Description "The first scheduled scan runs at {time}." Button "Scan now" | `empty` |
| Empty: no results | N/A: there's no search or filter on this screen | — | — | — |
| Error: full | `GET /api/sources` fails | `Banner variant="error"` | Title "Couldn't load sources". Description "The dashboard API returned an error ({status}). Try again in a moment." Action "Try again" | `error` |
| Error: partial | At least 1 source is Failing or Partly failing | Alert banner (error banner if every source is Failing), plus the affected rows with the error and hint | Title "{n} source has scan errors" / "{n} sources have scan errors". Description for 1 source: "{label}: {resource, or "every resource"} failed in the last {k} scans. Those credentials aren't being refreshed." For 2 or more: "{labels} had errors in recent scans. Their affected credentials aren't being refreshed." | `partial` |
| Secret missing | A source is declared, but its secret isn't set | `Banner variant="alert"`, plus the row badge "Secret missing" and the hint | Title "{n} source has no secret" / "{n} sources have no secret". Description "Run `npx wrangler secret put {secret}`, then Scan now." | `sources-missing-secret` |
| Member list unavailable | No account source has Account Settings Read | Meter hidden. `Banner variant="secondary"` in the coverage section. The covered list is still shown. | Title "Can't show coverage". Description "Add Account Settings Read to an account source to compare covered users with account members." | `sources-no-members` |
| Member list partly available | Some account sources lack Account Settings Read | The meter counts only the readable accounts, with a note under it | "Members of {accounts} aren't counted because their sources don't have Account Settings Read." | `sources-partial-members` |
| Stale | `status.stale = true` | Stale banner (same copy as 5.1) | Same as 5.1 | `stale` |
| Scan running | `status.running` | First Recent scans row shows "Running". Scan now is loading. | — | `scan-running` |
| Populated | Normal | As wireframe (with all sources OK, no banner) | — | `default` |
| Large data | 15 sources, 12 accounts, 500 members (480 uncovered), 60 unknown tokens with long names, 20 runs | Tables grow (no pagination); long source labels and token names wrap. Unknown tokens show 10 rows and "Show all 60 tokens". Uncovered list in columns inside the `Collapsible`. | — | `large` |
| Viewer | `role=viewer` | Same as admin, except: "Add source" becomes "Add your user API token" (hidden once they have one), the dialog shows only the user token form, and Replace/Remove appear only on their own dashboard source. | — | `partial&role=viewer` |
| Viewer without a token | The signed-in user has no user source | The "Your user API tokens aren't monitored" banner, and "Add your token" on their row in the unknown tokens table | — | `sources-viewer-uncovered` |
| Dashboard token failing | A dashboard source's token lost API Tokens Read | Failing badge and the 403 hint for user sources | — | `sources-token-failing` |
| Unknown tokens: none | `unknownTokens.items` empty | `Empty size="sm"` | "Every API token used in the last 7 days is monitored" | `sources-all-monitored` |
| Unknown tokens: unavailable | No account source has Account Settings Read | `Banner variant="secondary"` | Title "Can't check the audit logs". Description "Add Account Settings Read to an account source to find API tokens that aren't monitored." | `sources-no-audit-logs` |

#### Interactions

- **Add source:** opens the dialog (5.8) and sets `?add=1`.
- **Scan now:** same behavior and toasts as 5.1.
- **View errors:** opens the scan errors dialog (5.7) and sets `?run={id}`.
- **Token expiry cell:** links to the scanner token's credential detail when the token was found in a scan.
- **Uncovered members:** collapsed by default.
- **Sources table:** shows every configured source with no pagination: `SCAN_SOURCES` first, then dashboard sources by email. `SCAN_SOURCES` is limited to 50 entries, and the Worker logs an error and ignores any beyond that; dashboard sources are limited to 200.
- **Replace token:** opens 5.8 for that source (`?replace={id}`). **Remove:** opens the confirmation (`?remove={id}`); on success the toast "{email}'s user API tokens aren't monitored anymore." appears and the row disappears.
- **Add your token** (banner or unknown tokens row): opens 5.8 with User selected (`?add=user`).
- Adding, replacing, and removing user tokens are the only changes this screen makes (decision 56).

#### Copy

| Element | Text |
| --- | --- |
| Title | Sources |
| Description | Read-only Cloudflare API tokens the scanner uses. Account tokens are Worker secrets; user tokens can also be added here and are stored encrypted. Token values are never shown. |
| Primary button | Add source (admins) · Add your user API token (viewers without a token) |
| Dashboard source buttons | Replace token · Remove |
| Unknown tokens heading | Tokens in the audit logs that aren't monitored |
| Unknown tokens text | API tokens that made requests in the monitored accounts in the last 7 days, but that no source can see. A user token stays here until its owner adds a token; an account token shows up when an account source can't list it. |
| Unknown tokens columns | Token · Owner · Accounts · Requests · Last used · What to do |
| Secondary button | Scan now |
| Sources columns | Source · Covers · Last result · Token expires |
| Coverage lines | Account API tokens · {n} / Access service tokens · {n} / Advanced certificates · {ok} of {total} zones / User API tokens · {n} |
| Source statuses | OK · Partly failing · Failing · Secret missing · Not scanned yet. Under the badge when failures repeat: "Failed {n} scans in a row" |
| Coverage heading | User API token coverage |
| Coverage text | Cloudflare only shows a user's API tokens to that user, so each person adds their own read-only token here. Tokens created by members who aren't covered aren't monitored. |
| Meter | Label "Members covered", value "{covered} of {total}" |
| Covered list | Covered: {emails} |
| Uncovered toggle | Show {n} members without coverage |
| Scans heading | Recent scans |
| Scans columns | Started · Trigger · Duration · Result · Found · Alerts |
| Triggers | Scheduled · Manual · {email} |
| Empty state | No sources configured |
| Error | Couldn't load sources |

---

### 5.5 Notifications

**Purpose:** Control who gets alerted and when, and prove that each channel works.
**Primary action:** "Add channel" (admin).
**Secondary actions:** Send test, edit, turn on or off, or delete a channel. Change how email is sent and send a test email (decision 58). Change thresholds and save them.

#### Wireframe (desktop, 1440px)

```text
┌──────────────────────┬───────────────────────────────────────────────────────────────────────────────────────────┐
│ (sidebar)            │  Notifications                                                                            │
│                      │  Where alerts go and when they're sent. Each channel gets at most one digest per scan.    │
│                      │                                                                                           │
│                      │  ┌ Banner (alert), when a channel's last delivery failed ──────────────────────────────┐  │
│                      │  │ ⚠ Splunk HEC failed its last delivery                                               │  │
│                      │  │   HTTP 401 Unauthorized, 2 hours ago. Check its URL and auth header, then send a    │  │
│                      │  │   test.                                                                             │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │                                                                                           │
│                      │  Channels                                                              [+ Add channel]    │
│                      │  ┌─────────────────────────────────────────────────────────────────────────────────────┐  │
│                      │  │ Name                  Type     Destination                    Status      Last delivery       │
│                      │  │ Security team email   Email    security@example.org +2        ● On        ✓ Sent 2 hours ago  ⋯ │
│                      │  │ Splunk HEC            Webhook  https://splunk.acme.example/…  ● On        ✕ Failed 2 hours ago ⋯│
│                      │  │                                Auth header set · Signed                   HTTP 401              │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │                                                                                           │
│                      │  Email delivery                                        [✈ Send test email] [Change]       │
│                      │  How email channels send their digests.                                                   │
│                      │  ┌─────────────────────────────────────────────────────────────────────────────────────┐  │
│                      │  │ Sent with        Cloudflare Email Service                                           │  │
│                      │  │ From             credential-alerts@acme.example                                     │  │
│                      │  │ Configured in    deployment.json (email.from and email.allowedRecipients)           │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
│                      │                                                                                           │
│                      │  Alert thresholds                                                                         │
│                      │  ┌─────────────────────────────────────────────────────────────────────────────────────┐  │
│                      │  │ An alert is sent when a credential has this many days left. Expiry, leaked service  │  │
│                      │  │ tokens, and failed certificate renewals always alert.                               │  │
│                      │  │                                                                                     │  │
│                      │  │ API tokens (account and user)                                                       │  │
│                      │  │ ☐ 90 days  ☐ 60 days  ☑ 30 days  ☑ 14 days  ☑ 7 days  ☐ 3 days  ☑ 1 day             │  │
│                      │  │ Access service tokens                                                               │  │
│                      │  │ ☐ 90 days  ☐ 60 days  ☑ 30 days  ☑ 14 days  ☑ 7 days  ☐ 3 days  ☑ 1 day             │  │
│                      │  │ Advanced certificates                                                               │  │
│                      │  │ ☐ 90 days  ☐ 60 days  ☐ 30 days  ☑ 14 days  ☑ 7 days  ☐ 3 days  ☑ 1 day (always on) │  │
│                      │  │ Certificates renew automatically. A threshold only applies after Cloudflare's       │  │
│                      │  │ renewal window starts: 30 days before expiry for 3-month and 1-year certificates,   │  │
│                      │  │ 7 days for 1-month, and 3 days for 2-week certificates. 1 day always applies.       │  │
│                      │  │                                                                                     │  │
│                      │  │ [●] Alert when a source has errors 2 scans in a row                                      │  │
│                      │  │                                                                                     │  │
│                      │  │ Last changed by sam.lee@example.com, Dec 9, 2026              [Save thresholds]     │  │
│                      │  └─────────────────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────┴───────────────────────────────────────────────────────────────────────────────────────────┘
```

The wireframe shows the `notifications-failing` fixture.

Channel columns: Name 220px · Type 104px · Destination flexible · Status 104px · Last delivery 200px · Actions 48px.

With Microsoft 365 (`notifications-m365`), the Email delivery card reads:

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ ┌ Banner (alert, sm), when the client secret expires in 30 days or less ──────────┐ │
│ │ The Microsoft 365 client secret expires on Dec 30, 2026. Create a new secret in │ │
│ │ Microsoft Entra, then select Change and paste it.                               │ │
│ └─────────────────────────────────────────────────────────────────────────────────┘ │
│ Sent with        Microsoft 365 (Microsoft Graph) · Global or GCC                    │
│ From             credential-alerts@acme.example                                     │
│ Tenant           11111111-2222-3333-4444-555555555555 ⧉                             │
│ App (client) ID  66666666-7777-8888-9999-000000000000 ⧉                             │
│ Client secret    Set · expires Dec 30, 2026  [⧗ Expiring]                           │
│ Last changed by alex.morgan@example.com, Dec 1, 2026                                │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

#### Mobile differences (390px)

- "Add channel" becomes a full-width button under the Channels heading.
- The channel table becomes cards: name and status, type and destination, last delivery, and the ⋯ menu at top right.
- Email delivery: "Send test email" and "Change" go full width under the heading, and each card row stacks its label above its value.
- Thresholds (below 1280px): one checkbox group per credential type; the checkboxes wrap (2–3 rows per type).
- "Save thresholds" goes full width at the bottom of the card.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Page layout | `ResourceListPage` block | `title`, `description` | — |
| View-only banner | `Banner` | `variant="secondary"`, `icon={<InfoIcon />}` | Viewers only, at the top |
| Delivery banner | `Banner` | `variant="alert"` | One per failing channel, at most 3, then "and {n} more channels failed" |
| Section headings | `Text as="h2" variant="heading"` | — | — |
| Add channel | `Button` | `variant="primary"`, `icon={PlusIcon}` | Admin only |
| Channels table | `LayerCard className="p-0"` + `Table` | `Table.Header variant="compact"` | — |
| Status | `Badge` | `appearance="dot"`, `variant="success"` "On" or `variant="neutral"` "Off" | Text label, not just the dot |
| Row actions | `DropdownMenu` + `DropdownMenu.Item` + `DropdownMenu.Separator` | Trigger `Button variant="ghost" shape="square" size="sm"` with `DotsThreeIcon`, aria-label "Actions for {name}". Items: "Send test" (`PaperPlaneTiltIcon`), "Edit", "Turn off" or "Turn on", then "Delete" with `variant="danger"` | Admin only |
| Email delivery card (decision 58) | `LayerCard` + `<dl>` | `className="px-5 py-4"`. Rows: Sent with, From, and for Microsoft 365 Tenant and App (client) ID (`InlineCopyText`) and Client secret ("Set" or "Not set", "· expires {date}", then `CredentialStatusBadge` "Expiring" or "Expired" with its icon); for Cloudflare, "Configured in" (config names in `font-mono text-[0.9em]`) | Skeleton rows shaped like the label and value columns while loading (`SkeletonLine` widths are percentages); `Banner variant="error" size="sm"` "Couldn't load the email delivery setting." with "Try again" |
| Email delivery banners | `Banner size="sm"` inside the card, one sentence and no title (the `sm` banner runs a title into its description) | `variant="error"` "Email can't be sent: …" when `from` is null; `variant="alert"` (secret expiring) or `"error"` (expired). Viewers get "Ask an admin…" endings, never steps only an admin can do | — |
| Send test email focus | — | After the test, focus returns to "Send test email" (it blurs while loading); failures show the server's message, for example the test limit | — |
| Send test email, Change | `Button` ×2 | `variant="secondary"`; Send test email has `PaperPlaneTiltIcon`, `loading`, and is disabled while `from` is null | Admin only. Change opens the dialog (5.14, `?email=1`) |
| Remove Microsoft 365 settings (decision 59) | `Button` + `LayerDialog.Alert` | `variant="secondary-destructive"`, `size="sm"`, at the bottom of the card when Microsoft 365 settings exist. Opens the confirmation (`?email=remove`): title "Remove the Microsoft 365 settings?", action "Remove" (`destructive`) | Admin only |
| Threshold card | `LayerCard` | `className="px-5 py-4"` | Not nested |
| Threshold table (1280px and wider; decision 46) | `Table` in a ringed scroll wrapper, `Table.Header variant="compact"` | Columns: "Credential type", then 90, 60, 30, 14, 7, 3 days and 1 day. One row per `THRESHOLD_GROUPS` group: a sticky row header (`Table.Head sticky="left"`, `scope="row"`, row-striped background) with the label, a hint ("Origin CA and Authenticated Origin Pulls"), and the row's validation error; then a `Checkbox` per threshold with the accessible name "{label}: {n} days" | `disabled` for viewers. Edge certificates' "1 day" is always checked and disabled ("… (always on)"). Below the table: the renewal-window note, plus "Cloudflare doesn't renew the other certificates, so every selected threshold applies." |
| Threshold groups (below 1280px) | `Checkbox.Group` + `Checkbox.Item` | `legend` per group, `description` = hint, `orientation="horizontal"`, `value`, `allValues` | Same rules as the table |
| Certificate note | `Text` | `variant="secondary"` | Under the certificates group |
| Source failure alerts | `Switch` | `label="Alert when a source has errors 2 scans in a row"`, `checked`, `onClick` | `disabled` for viewers |
| Save | `Button` | `variant="secondary"` (the page's single primary is "Add channel"), `loading`, disabled until something changes | Admin only |
| Last changed | `Text` | `variant="secondary"` | — |
| Empty channels | `Empty` | `size="base"`, `EnvelopeSimpleIcon` | — |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | First load | Skeleton rows (3) in the channels table and a skeleton threshold card | (screen reader) "Loading notification settings" | `loading` |
| Empty: first run | 0 channels | `Empty` in place of the channels table. Thresholds still shown. | Title "No channels yet". Description "Alerts can't reach anyone until you add an email or webhook channel." Admin: Button (primary) "Add channel". Viewer: description ends "Ask an admin to add one." | `empty` |
| Empty: no results | N/A: no search or filter | — | — | — |
| Error: full | Both `GET /api/channels` and `GET /api/settings` fail | `Banner variant="error"` | Title "Couldn't load notification settings". Description "The dashboard API returned an error ({status}). Alerts already set up keep working. Try again in a moment." Action "Try again" | `error` |
| Error: partial | One of the two calls fails | The section that loaded is shown. The other section shows `Banner variant="error" size="sm"`: "Couldn't load channels." or "Couldn't load thresholds.", with "Try again". | — | `notifications-partial` |
| Stale | N/A: settings are read live from D1 | — | — | — |
| Delivery failing | A channel's `lastDelivery.status = failed` | Alert banner. The row's last-delivery cell shows the error. | Title "{name} failed its last delivery". Description "{error}, {relative time}. Check its {recipients / URL and auth header}, then send a test." | `notifications-failing` |
| Sender missing | `alertFrom` is null and at least one email channel exists | `Banner variant="error"` at the top, plus the error banner in the Email delivery card | Top: title "Email alerts can't be sent". Description (admin) "Email delivery isn't set up. See Email delivery below." (viewer) "Email delivery isn't set up. Ask an admin to set it up under Email delivery below." Card, Cloudflare (admin): "Email can't be sent: the ALERT_FROM Worker variable isn't set. Set it to an address on a domain onboarded to Email Service and deploy, or switch to Microsoft 365." Card, Microsoft 365 (admin): "Email can't be sent: Microsoft 365 isn't set up yet. Select Change to set it up." Viewers: "Email can't be sent: {Microsoft 365 / email delivery} isn't set up yet. Ask an admin to set it up here." | `notifications-no-sender`, `notifications-no-email-binding` |
| Microsoft 365 secret expiring | `provider = microsoft365` and `secretExpiresAt` is 30 days away or less (or past) | `Banner variant="alert"` (`"error"` once expired) in the Email delivery card, and an Expiring or Expired status badge on the Client secret row | "The Microsoft 365 client secret {expires / expired} on {date}. Create a new secret in Microsoft Entra, then select Change and paste it." Viewers: "… Ask an admin to create a new secret in Microsoft Entra and update it here." | `notifications-m365` |
| Email setting fails to load | `GET /api/settings/email` fails | `Banner variant="error" size="sm"` in place of the card | "Couldn't load the email delivery setting." with "Try again" | `notifications-email-error` |
| Too many tests | 20 tests in 10 minutes (spec 12) | `error` toast | "Test email failed: You've sent 20 tests in the last 10 minutes. Wait a few minutes, then try again." | `notifications-tests-limited` |
| Test or save fails | Writes return 5xx, tests return `ok: false` | `error` toast (Send test from the menu, turn on or off) or inline banner (Save thresholds) | "Test to {name} failed: HTTP 401 Unauthorized." · "Couldn't save thresholds. Internal error" | `default&fail=mutations` |
| Populated | Normal | As wireframe, no banner | — | `default` |
| Large data | 20 channels, 20 recipients, 60-character names | Names truncate with `Tooltip`. Destination shows "a@acme.example +19 more". | — | `large` |
| Viewer | `role=viewer` | View-only banner. No Add, no ⋯ menu. Checkboxes and switch disabled. No Save button. | Banner: Title "You have view-only access". Description "Admins can change channels and thresholds. If you need access, ask one of the admins listed on the Admins page." | `viewer` |

#### Interactions

- **Add channel:** opens the channel dialog (5.9.1) and sets `?channel=new`. **Edit** sets `?channel={id}`. There can be at most 20 channels. At 20, "Add channel" is replaced by the text "You've reached the limit of 20 channels. Delete one to add another." The API returns `422` for a 21st.
- **Send test** (from the menu):
  - Sends `POST /api/channels/{id}/test`.
  - Success: toast "Test sent to {name}."
  - Failure: `error` toast "Test to {name} failed: {error}." with the action "Edit channel".
  - The last delivery cell updates.
- **Turn off:** happens immediately, with the toast "{name} turned off. It won't get alerts until you turn it on." If it's the last channel that's on, a confirmation comes first (5.9.2, `?confirm=off:<id>`). **Turn on:** happens immediately, with the toast "{name} turned on."
- **Delete:** confirmation (5.9.2, `?confirm=delete:<id>`), then the toast "{name} deleted."
- **Email delivery (decision 58):**
  - "Remove Microsoft 365 settings" (decision 59) confirms, then sends `DELETE /api/settings/email/microsoft365`. The description says what happens to email: "Email keeps going out through Cloudflare Email Service." · "Email switches to Cloudflare Email Service, from {ALERT_FROM}." · "Email alerts stop until someone sets up Microsoft 365 again, because this Worker can't send through Cloudflare Email Service.", after "The tenant, app, sender, and stored client secret are deleted from this monitor." and before "The app registration stays in Microsoft Entra: delete its client secret there too." Success toast: "Microsoft 365 settings removed. Email goes out through Cloudflare Email Service." or "… Email can't be sent until it's set up again."
  - "Send test email" sends `POST /api/settings/email/test` with the saved setting, to the signed-in admin's own email. Success: toast "Test email sent to {email}." Failure: `error` toast "Test email failed: {error}" with the action "Change".
  - "Change" opens the email delivery dialog (5.14).
- **Thresholds:**
  - The certificates "1 day" checkbox can't be changed.
  - Changing a checkbox or the switch marks the form as changed and enables Save.
  - Leaving the page with unsaved changes shows the browser's `beforeunload` prompt.
  - Validation runs on Save: every group except Edge certificates (which always has 1 day) needs at least 1 threshold ("Select at least 1 threshold."), shown in the row header (table) or as the `Checkbox.Group` `error`; the row's checkboxes use `variant="error"`.
  - Save sends `PUT /api/settings`. Success: toast "Thresholds saved. They apply from the next scan." Failure: inline `Banner variant="error" size="sm"` in the card, "Couldn't save thresholds. {error}", and the changes stay.
- **No optimistic updates.** "Turn off" and "Turn on" wait for the server, and the badge updates afterwards.

#### Copy

| Element | Text |
| --- | --- |
| Title | Notifications |
| Description | Where alerts go and when they're sent. Each channel gets at most one digest per scan. |
| Primary button | Add channel |
| Section headings | Channels · Email delivery · Alert thresholds |
| Channel columns | Name · Type · Destination · Status · Last delivery |
| Channel statuses | On · Off |
| Last delivery | Sent {relative time} · Failed {relative time} · No deliveries yet |
| Webhook flags | Auth header set · Signed |
| Row menu | Send test · Edit · Turn off · Turn on · Delete |
| Email delivery description | How email channels send their digests. |
| Email delivery rows | Sent with · From · Tenant · App (client) ID · Client secret · Configured in |
| Sent with | Cloudflare Email Service · Microsoft 365 (Microsoft Graph) · {Global or GCC / GCC High / DoD} |
| Email delivery buttons | Send test email · Change · Remove Microsoft 365 settings |
| Threshold intro | An alert is sent when a credential has this many days left. Expiry, leaked service tokens, and failed certificate renewals always alert. |
| Group legends | API tokens (account and user) · Access service tokens · Advanced certificates |
| Options | 90 days · 60 days · 30 days · 14 days · 7 days · 3 days · 1 day (certificates: "1 day (always on)") |
| Certificate note | Certificates renew automatically. A threshold only applies after Cloudflare's renewal window starts: 30 days before expiry for 3-month and 1-year certificates, 7 days for 1-month, and 3 days for 2-week certificates. 1 day always applies. |
| Switch | Alert when a source has errors 2 scans in a row |
| Save | Save thresholds |
| Last changed | Last changed by {email}, {date} |
| Empty state | No channels yet |
| Error | Couldn't load notification settings |

---

### 5.6 Mute dialog

**Purpose:** Stop alerts for one credential, with an accountable reason.
**Primary action:** "Mute alerts".
**Secondary actions:** Cancel.

#### Wireframe (desktop, 1440px)

```text
                 ┌──────────────────────────────────────────────────┐
                 │ Mute alerts for terraform-staging            [×] │
                 │ Muted credentials don't send alerts and are      │
                 │ hidden from Needs action. Muting ends            │
                 │ automatically when the credential is renewed.    │
                 ├──────────────────────────────────────────────────┤
                 │ Reason                                           │
                 │ ( ) It's meant to expire                         │
                 │ (•) No longer used, will be deleted              │
                 │ ( ) Renewal is already planned                   │
                 │ ( ) Other                                        │
                 │                                                  │
                 │ Note (optional)                                  │
                 │ ┌──────────────────────────────────────────────┐ │
                 │ │ Replaced by terraform-staging-2.             │ │
                 │ └──────────────────────────────────────────────┘ │
                 │ Everyone who can see this dashboard can read it. │
                 │                                                  │
                 │ Mute until                                       │
                 │ [ It's renewed or deleted                     ▾ ]│
                 ├──────────────────────────────────────────────────┤
                 │                          [Cancel] [Mute alerts]  │
                 └──────────────────────────────────────────────────┘
```

For No expiry credentials, the reason "It's meant to expire" is replaced by "Approved exception (no expiry)". The
description becomes "Muted credentials are hidden from the No expiry list. Muting ends automatically if the
credential gets an expiry date."

#### Mobile differences (390px)

`LayerDialog` becomes a bottom sheet automatically. All fields go full width.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Dialog | `LayerDialog.Root` + `LayerDialog.Content` | Root: `open` controlled by `?mute=1` (never conditionally rendered), `dismissDisabled` while saving. Content: `size="sm"` | Kumo's default focus handling: first focusable element on open, back to the trigger on close |
| Title and description | `LayerDialog.Title`, `LayerDialog.Description` | — | — |
| Body | `LayerDialog.Body` | — | — |
| Reason | `Radio.Group` + `Radio.Item` | `legend="Reason"`, `orientation="vertical"`, `error` | — |
| Note | `InputArea` | `label="Note"`, `description`, `error`, `autoResize`, `minRows={2}`, `maxRows={5}`, native `maxLength={280}` | Required only when the reason is Other (checked by validation, not the native `required`) |
| Until | `Select` | `label="Mute until"`, `items` | — |
| Custom date | `Input` | `type="date"`, `label="Date"`, `min` tomorrow, `max` 1 year from now, `error` | Shown when "A specific date" is chosen. A native date input is keyboard accessible and needs no popover; Kumo `DatePicker` is a calendar only and would need a `Popover`. |
| Save error | `Banner` | `variant="error"`, `size="sm"` | Top of the body |
| Actions | `LayerDialog.Actions` + `LayerDialog.Action` | `dismissLabel="Cancel"`, Action `loading` | — |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | N/A: the dialog opens with data already on the page | — | — | — |
| Empty: first run | N/A | — | — | — |
| Empty: no results | N/A | — | — | — |
| Error: full | `POST` fails | Inline error banner. The dialog stays open with its values. | "Couldn't mute alerts. {error message}" | `default&fail=mutations` + `/credentials/crd_default?mute=1` |
| Error: partial | N/A | — | — | — |
| Stale | N/A | — | — | — |
| Populated | Open | As wireframe | — | `default` + `/credentials/crd_default?mute=1` |
| Validation | Submit with missing fields | Inline errors | "Choose a reason." · "Add a note when the reason is Other." · "Choose a date after today." | `default` + `/credentials/crd_default?mute=1` |
| Saving | Submit | Action `loading`, fields disabled, dismissal blocked | — | — |
| Large data | 120-character credential name | Title wraps over 2–3 lines | — | `large` + `/credentials/crd_large_token?mute=1` |

#### Interactions

- **Validation:** runs on blur and on submit. Submit is never disabled; errors explain what to fix.
- **Success:** the dialog closes, the toast "Alerts muted for {name}." appears, and the detail page refetches.
- **`Esc` and Cancel:** close without saving.

#### Copy

| Element | Text |
| --- | --- |
| Title | Mute alerts for {name} |
| Description | Muted credentials don't send alerts and are hidden from Needs action. Muting ends automatically when the credential is renewed. |
| Reason options | It's meant to expire · No longer used, will be deleted · Renewal is already planned · Approved exception (no expiry) · Other |
| Note label and help | Note · Everyone who can see this dashboard can read it. |
| Until options | It's renewed or deleted · 7 days from now · 30 days from now · 90 days from now · A specific date |
| Primary button | Mute alerts |
| Dismiss | Cancel |
| Error | Couldn't mute alerts. {error message} |

---

### 5.7 Scan errors dialog

**Purpose:** Show exactly what failed in one scan run and how to fix it.
**Primary action:** N/A: read-only. It closes with the X button or `Esc`.
**Secondary actions:** Copy the secret name or command.

#### Wireframe (desktop, 1440px)

```text
         ┌──────────────────────────────────────────────────────────────────────────────┐
         │ Scan errors · Dec 10, 2026, 12:00 PM EST                                 [×] │
         │ 1 error. Everything else in this scan succeeded.                             │
         ├──────────────────────────────────────────────────────────────────────────────┤
         │ Source           Scope            What failed          Error and fix         │
         │ NIST - Staging   NIST - Staging   Account API tokens   HTTP 403 Forbidden    │
         │                                                        Add Account API Tokens│
         │                                                        Read to               │
         │                                                        SCAN_TOKEN_STAGING ⧉  │
         └──────────────────────────────────────────────────────────────────────────────┘
```

#### Mobile differences (390px)

A bottom sheet. Errors show as a stacked list (source, scope, what failed, error, hint) instead of a table.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Dialog | `LayerDialog.Root` + `LayerDialog.Content` | Root: `open` controlled by `?run=`. Content: `size="lg"` | The wireframe shows the `partial` fixture. Other hints (for example 429) appear in `large`. No `LayerDialog.Actions`: read-only, closed with X or `Esc` |
| Table | `Table` | `Table.Header variant="compact"` | Up to 200 errors, then "and {n} more errors" |
| Secret name | `InlineCopyText` | — | — |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | `GET /api/scans/:id` pending | 4 skeleton rows | — | `loading` + `/sources?run=run_ok` |
| Empty: first run | Run with 0 errors (opened from the URL) | `Empty size="sm"` | Title "This scan had no errors" | `default` + `/sources?run=run_ok` |
| Empty: no results | N/A | — | — | — |
| Error: full | Request fails | `Banner variant="error" size="sm"` | "Couldn't load this scan's errors. Try again." Action "Try again" | `error` + `/sources?run=run_ok` |
| Error: partial | N/A | — | — | — |
| Stale | N/A | — | — | — |
| Populated | Errors exist | As wireframe | — | `partial` + `/sources?run=run_partial` |
| Large data | 250 errors | 200 rows, then "and 50 more errors" | — | `large` + `/sources?run=run_big` |

#### Interactions

Closing removes `?run=` from the URL. Focus returns to the "View errors" button that opened the dialog.

#### Copy

| Element | Text |
| --- | --- |
| Title | Scan errors · {absolute time} |
| Description | {n} errors. Everything else in this scan succeeded. (For a failed run: "{n} errors. Nothing could be scanned.") |
| Columns | Source · Scope · What failed · Error and fix |
| Empty state | This scan had no errors |
| Error | Couldn't load this scan's errors. Try again. |

---

### 5.8 Add source dialog

**Purpose:** Walk an operator through adding an account scanning token (instructions only: it needs a Worker secret
and a deploy), and let anyone add their own read-only user API token without the CLI (decision 56).
**Primary action:** Account kind: none, instructions only. User kind: "Add token" (or "Replace token").
**Secondary actions:** Switch kind (admins only), copy commands, open Cloudflare token pages, expand "Already have a
token that's missing a permission?".

#### Wireframe (desktop, 1440px)

```text
         ┌──────────────────────────────────────────────────────────────────────────────┐
         │ Add a source                                                             [×] │
         │ A source is a read-only API token stored as a Worker secret. You need        │
         │ deploy access to this Worker.                                                │
         ├──────────────────────────────────────────────────────────────────────────────┤
         │ ┌─────────────────────────────────┐ ┌─────────────────────────────────┐      │
         │ │ (•) Account                     │ │ ( ) User                        │      │
         │ │ Account API tokens, Access      │ │ One person's own user API       │      │
         │ │ service tokens, and advanced    │ │ tokens. They create the token   │      │
         │ │ certificates in one account.    │ │ themselves.                     │      │
         │ └─────────────────────────────────┘ └─────────────────────────────────┘      │
         │                                                                              │
         │ The easiest way is to run npm run setup in the project again and add the     │
         │ account under Accounts to scan. It asks for the token and deploys. To do it  │
         │ by hand:                                                                     │
         │ 1. Create an account API token  ↗ with these read permissions:               │
         │    • Account API Tokens Read                                                 │
         │    • Access: Service Tokens Read                                             │
         │    • Zone Read (all zones in the account)                                    │
         │    • SSL and Certificates Read (all zones in the account)                    │
         │    • Account Settings Read (optional, shows user token coverage)             │
         │    Give it an expiry date. This dashboard will remind you before it expires. │
         │ 2. Store it as a Worker secret:                                              │
         │    ┌──────────────────────────────────────────────────────────────────────┐  │
         │    │ npx wrangler secret put SCAN_TOKEN_PROD --name cf-token-expira… ⧉  │  │
         │    └──────────────────────────────────────────────────────────────────────┘  │
         │ 3. Add it to sources in deployment.json, then run npm run deploy:            │
         │    ┌──────────────────────────────────────────────────────────────────────┐  │
         │    │ { "id": "prod", "kind": "account", "label": "NIST - Production",     │  │
         │    │   "accountId": "<account ID>", "secret": "SCAN_TOKEN_PROD" }         │  │
         │    └──────────────────────────────────────────────────────────────────────┘  │
         │ 4. Select Scan now. The new source shows up here with its result.            │
         └──────────────────────────────────────────────────────────────────────────────┘
```

**User kind (decision 56).** Viewers see only this form, titled "Add your user API token" (no Kind radio). Replacing a
token titles it "Replace {email}'s token". Description: "Cloudflare only shows a user's API tokens to that user, so the
monitor needs a read-only token from each person. It's checked with Cloudflare, stored encrypted, and only used to
read token names and expiry dates."

```text
         │ 1. Open My Profile > API Tokens ↗ in the Cloudflare dashboard and select Create token. In the new     │
         │    Settings view it's under your profile icon > Settings > User settings > API credentials > API tokens.│
         │ 2. Name it, for example Credential expiry monitor (read-only). Select Start from scratch, then Start     │
         │    with a User policy.                                                                                   │
         │ 3. In the User policy, set these two permissions to Read and leave the others off:                      │
         │    • API Tokens: Read, so the monitor can list your tokens and their expiry dates                        │
         │    • User Details: Read, so it knows whose tokens they are                                               │
         │ 4. Under Token expiration, choose 1 year. This dashboard reminds you before it expires.                  │
         │ 5. Select Continue to summary, then Create token, and copy the token. It starts with cfut_ and is only   │
         │    shown once.                                                                                           │
         │ 6. Paste it here:                                                                                        │
         │    User API token                                                                                        │
         │    [••••••••••••••••••••••••••••••••]                                                                    │
         │    It's checked with Cloudflare before it's saved, and never shown again.                                │
         │ ▸ Already have a token that's missing a permission?                                                      │
         ├──────────────────────────────────────────────────────────────────────────────────────────────────────────┤
         │ [Cancel]                                                                                   [Add token]   │
```

The collapsible says: "In My Profile > API Tokens, select Edit on the token. In its User policy, set API Tokens and
User Details to Read, then select Continue to summary and Update token. The token value doesn't change, so paste the
same value above." For admins, the field description is "It's checked with Cloudflare before it's saved. You can add
someone else's token: its owner is shown as the source."; when replacing, "Paste a token created by {email}. It's
checked with Cloudflare before it replaces the old one."

Field errors (from the server, shown under the field): "Paste the token." · "That doesn't look like an API token. Copy
the whole value again, with no spaces." · "This is an account API token (it starts with cfat_). Create a user API token
in My Profile > API Tokens instead; user tokens start with cfut_." · "Cloudflare didn't accept this token. …" · "This
token is {status} in Cloudflare. …" · "This token can't read your user details, so the monitor can't tell whose tokens
these are. To fix it, open My Profile > API Tokens in the Cloudflare dashboard, select Edit on the token, and in its
User policy set User Details to Read, then select Continue to summary and Update token. The token value doesn't change,
so paste the same token here again." · the same for API Tokens ("This token can't read your API tokens. …") · "This
token can do more than the monitor needs ({permissions}). Create a user API token with only API Tokens Read and User
Details Read in a User policy." · "This token belongs to {email}, but you're signed in as {email}. You
can only add your own token; an admin can add one for someone else." · "{email}'s tokens are already monitored by the
{secret} Worker secret." · "This token never expires. …" (decision 59) Other failures (for example `502` when Cloudflare can't be reached) show an error `Banner`
(`role="alert"`) right under the token field: "Couldn't add the token. {message}". After any error, focus returns to
the token field.

On success the dialog closes, the toast "{email}'s user API tokens are now monitored. Scanning them now." (or "Token
replaced for {email}. Scanning user API tokens now.") appears, and a scan of the User API tokens page starts (4.3).

#### Mobile differences (390px)

A bottom sheet. The radio cards stack. Code blocks scroll horizontally.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Dialog | `LayerDialog.Root` + `LayerDialog.Content` | Root: `open` controlled by `?add=1`, `?add=user`, or `?replace=`. Content: `size="lg"` | `LayerDialog.Actions` (Cancel + "Add token") for the User kind only |
| Kind | `Radio.Group` + `Radio.Item` | `appearance="card"`, `orientation="horizontal"` (vertical below 640px), `legend="Kind"` (visually hidden) | Admins only, and not when replacing |
| Token field | `SensitiveInput` | `label="User API token"`, `autoComplete="off"`, `spellCheck={false}`, `error` from `fields.token` | Inside a `<form>`; Enter submits |
| Missing permission help | `Collapsible.Root` + `DefaultTrigger` + `DefaultPanel` | — | Collapsed by default |
| Steps | `<ol>` + `Text` | — | — |
| Commands | `ClipboardText` | `size="base"`, `text` | The `wrangler secret put` command (`cf` doesn't set single secrets yet) |
| Config snippet | `Code.Block` | `lang="jsonc"`, `code` = the snippet | Placeholders (`<account ID>`) stay in the text; don't use `values` interpolation, because the operator has to replace them |
| Command | `ClipboardText` | `size="base"`, `text="npx wrangler secret put SCAN_TOKEN_<NAME> --name cf-token-expiration-notifier"` | Same as the Commands row, listed for the User kind |
| Token page link | `Link` + `Link.ExternalIcon` | `target="_blank"` | Account: the account API tokens deep link (4.2). User: `https://dash.cloudflare.com/profile/api-tokens`. |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | N/A: static content | — | — | — |
| Empty: first run | N/A | — | — | — |
| Empty: no results | N/A | — | — | — |
| Error: full | N/A: no data is loaded | — | — | — |
| Error: partial | N/A | — | — | — |
| Stale | N/A | — | — | — |
| Populated (Account) | Open | As wireframe | — | `default` + `/sources?add=1` |
| Populated (User) | Kind = User | User steps and the token field | — | `default` + `/sources?add=1`, then choose User; `sources-viewer-uncovered` + `?add=user` |
| Submitting | "Add token" selected | The action shows its loader, the field is read-only (not disabled, so it keeps focus; UI review 2026-12-15 #1), the dialog can't be dismissed, and a polite live region says "Checking the token with Cloudflare…" | — | any |
| Field error | The server rejects the token | The field turns to its error state with the message under it, and focus returns to it | 5.8 field errors | Token text containing `noread`, `nouser`, `noexpiry`, `write`, `bad`, or starting with `cfat_` (13.3) |
| Error: other | `502` or another error without a field | Error `Banner` (`role="alert"`) right under the token field, so it's in view on a phone (review #2) | "Couldn't add the token. {message}" | `&fail=mutations` |
| Large data | N/A | — | — | — |

#### Interactions

The kind defaults to Account for admins (User with `?add=user`); viewers always get User. Copy buttons give their own
feedback. Closing removes `?add`/`?replace` and returns focus to the button that opened it. The token is never kept
after the dialog closes.

#### Copy

| Element | Text |
| --- | --- |
| Title | Add a source (admins) · Add your user API token (viewers) · Replace {email}'s token |
| Description | Account: "A source is a read-only API token stored as a Worker secret. You need deploy access to this Worker." User: as above (decision 56). |
| Kind options | Account: "Account API tokens, Access service tokens, and certificates in one account." · User: "One person's own user API tokens. Paste their read-only token here." |
| Actions | Cancel · Add token (Replace token when replacing) |
| Steps | As in the wireframe |
| Empty state | N/A |
| Error | N/A |

---

### 5.9 Channel dialogs

#### 5.9.1 Add or edit channel

**Purpose:** Create or change an email or webhook channel and prove it works before saving.
**Primary action:** "Save channel" (when adding) or "Save changes" (when editing).
**Secondary actions:** Send test, Cancel.

##### Wireframe (desktop, 1440px)

```text
                ┌────────────────────────────────────────────────────────────┐
                │ Add channel                                            [×] │
                │ Each channel gets at most one digest per scan, listing     │
                │ every new alert.                                           │
                ├────────────────────────────────────────────────────────────┤
                │ Type                                                       │
                │ [  Email  |  Webhook  ]                                    │
                │                                                            │
                │ Name                                                       │
                │ [ Splunk HEC                                             ] │
                │                                                            │
                │ ── Email ──────────────────────────────────────────────────│
                │ Recipients                                                 │
                │ [ security@example.org × ] [ sam.lee@example.com × ] [   ] │
                │ Up to 20 addresses. Press Enter after each one.            │
                │                                                            │
                │ ── Webhook ────────────────────────────────────────────────│
                │ URL                                                        │
                │ [ https://splunk.acme.example/services/collector/raw     ] │
                │ Must use HTTPS. Stored encrypted. After saving, only the   │
                │ host is shown.                                             │
                │ ▸ Authentication (optional)                                │
                │   Header name   [ Authorization                          ] │
                │   Header value  [ ••••••••••••••••••••              👁   ] │
                │   Signing secret[ ••••••••••••                      👁   ] │
                │   If set, each request has an X-Signature-256 header: an   │
                │   HMAC-SHA256 of the body.                                 │
                │                                                            │
                │ [●] On                                                     │
                │                                                            │
                │ [✈ Send test]                                              │
                │ ┌ Banner (sm) ───────────────────────────────────────────┐ │
                │ │ ✓ Test sent at 2:14 PM. Check that it arrived.         │ │
                │ └────────────────────────────────────────────────────────┘ │
                ├────────────────────────────────────────────────────────────┤
                │                               [Cancel] [Save channel]      │
                └────────────────────────────────────────────────────────────┘
```

Only the section for the selected type is shown. Both are drawn above for reference.

When editing a webhook:

- The URL shows as read-only text `https://splunk.acme.example/…` with a "Replace URL" button that reveals an empty `Input`.
- Header value and signing secret show "Set" with "Replace" and "Remove" buttons, or "Not set".
- Stored values are never sent back to the browser.

##### Mobile differences (390px)

A bottom sheet. "Send test" goes full width.

##### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Dialog | `LayerDialog.Root` + `LayerDialog.Content` | Root: `open` controlled by `?channel=`, `dismissDisabled` while saving. Content: `size="base"` | — |
| Type | `Radio.Group` + `Radio.Item` | `appearance="segmented"`, `legend="Type"` | Add only. When editing, shown as text. |
| Name | `Input` | `label="Name"`, `maxLength={60}`, `error` | — |
| Recipients | `TagInput` | `label="Recipients"`, `description`, `maxValues={20}`, `validateValue` (email), `error` | — |
| URL | `Input` | `label="URL"`, `type="url"`, `description`, `error` | — |
| Auth section | `Collapsible.Root` + `Collapsible.DefaultTrigger` + `Collapsible.DefaultPanel` | — | Opens by default when editing a channel that has auth set |
| Header name | `Input` | `label="Header name"`, `placeholder="Authorization"` | — |
| Header value, signing secret | `SensitiveInput` | `label`, `description`, `autoComplete="off"` | Write-only. Never pre-filled. |
| On/off | `Switch` | `label="On"`, `checked` | — |
| Send test | `Button` | `variant="secondary"`, `icon={PaperPlaneTiltIcon}`, `loading` | Tests the current form values. On edit, the server fills in the stored secrets. |
| Test result | `Banner` | `size="sm"`, `variant="default"` (success, with `CheckCircleIcon`) or `"error"` | `aria-live="polite"`. The blue `default` variant is used for success on purpose: Kumo `Banner` has no success variant. |
| Save error | `Banner` | `variant="error"`, `size="sm"` | Top of the body |
| Actions | `LayerDialog.Actions` + `LayerDialog.Action` | `dismissLabel="Cancel"`, `loading` | Exactly one action, as `LayerDialog.Actions` requires |

##### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | Edit opened from the URL before channels load | `SkeletonLine` fields | — | `loading` + `/notifications?channel=chn_email` |
| Empty: first run | Add | Empty form, Type = Email | — | `default` + `/notifications?channel=new` |
| Empty: no results | N/A | — | — | — |
| Error: full | Save fails | Inline error banner. Values kept. | "Couldn't save the channel. {error message}" | `default&fail=mutations` + `/notifications?channel=new` |
| Error: partial | Test fails, form still valid | Error test banner | "Test failed: {error}. Check the details and try again." | `default&fail=mutations` + `/notifications?channel=chn_webhook` |
| Stale | N/A | — | — | — |
| Populated | Edit | Pre-filled except secrets | — | `default` + `/notifications?channel=chn_webhook` |
| Validation | Submit or blur | Inline field errors | "Enter a name." · "Add at least 1 recipient." · "{value} isn't a valid email address." · "Enter a URL that starts with https://." · "Use a public hostname, not an IP address or internal name." · "Put credentials in the auth header, not the URL." (decision 52) · "Header names can only use letters, numbers, and hyphens." · "Enter a header value, or clear the header name." | `default` + `/notifications?channel=new` |
| Large data | 20 recipients | `TagInput` wraps. A 21st entry is blocked with the message "You can add up to 20 recipients." | — | `large` + `/notifications?channel=chn_email` |

##### Interactions

- **Validation:** runs on blur and on submit.
- **Send test:** checks the form first. It sends `POST /api/channels/test` with the draft (plus `id` when editing). Any result replaces the previous one.
- **Save:** `POST /api/channels` (add) or `PATCH /api/channels/:id` (edit). Success closes the dialog with the toast "{name} saved." and refetches the list.
- **`Esc` and Cancel:** close without saving. If the form has changed, ask the browser first with `confirm()`: "Discard changes to this channel?"

##### Copy

| Element | Text |
| --- | --- |
| Title | Add channel · Edit {name} |
| Description | Each channel gets at most one digest per scan, listing every new alert. |
| Labels | Type · Name · Recipients · URL · Authentication (optional) · Header name · Header value · Signing secret · On |
| Help text | Up to 20 addresses. Press Enter after each one. · Must use HTTPS. Stored encrypted. After saving, only the host is shown. · For example: Splunk <HEC token>. Stored encrypted and never shown again. · If set, each request has an X-Signature-256 header: an HMAC-SHA256 of the body. |
| Name placeholder | Security team email |
| Buttons | Send test · Replace URL · Replace · Remove |
| Primary button | Save channel · Save changes |
| Test success | Email: "Test sent to {n} recipients at {time}. Check that it arrived." Webhook: "Test delivered at {time}: HTTP {status}." |
| Test error | Test failed: {error}. Check the details and try again. |
| Error | Couldn't save the channel. {error message} |

#### 5.9.2 Delete or turn off channel confirmation

**Purpose:** Confirm an action that stops alerts.
**Primary action:** "Delete channel" (destructive) or "Turn off channel" (destructive).
**Secondary actions:** Cancel.

```text
                ┌──────────────────────────────────────────────────┐
                │ Delete Splunk HEC?                               │
                │ Alerts will stop going to this channel. Its      │
                │ delivery history stays in Alert history.         │
                │ ┌ Banner (alert, sm), only for the last channel  │
                │ │ This is your only channel that's on. After      │
                │ │ this, nobody gets alerts.                       │
                │ └──────────────────────────────────────────────── │
                │                       [Cancel] [Delete channel]  │
                └──────────────────────────────────────────────────┘
```

- **Mobile:** a bottom sheet.
- **Components:** `LayerDialog.Alert` + `LayerDialog.Content size="sm"` + `LayerDialog.Title` + `LayerDialog.Description` + `Banner size="sm" variant="alert"` + `LayerDialog.Actions` (dismiss label "Cancel") + `LayerDialog.Action variant="destructive" loading`.
- **Why not `DeleteResource`:** the Kumo `DeleteResource` block makes you type the name. That isn't needed here, because deleting a channel can be undone by adding it again, and no data is lost.
- **Opening:** from the row menu, or from the URL `/notifications?confirm=delete:<channel ID>` or `?confirm=off:<channel ID>`. The `open` prop follows the URL.

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | N/A: opens with channel data already loaded | — | — | — |
| Empty: first run | N/A | — | — | — |
| Empty: no results | N/A | — | — | — |
| Error: full | `DELETE` or `PATCH` returns 5xx | Inline `Banner variant="error" size="sm"`. The dialog stays open. | "Couldn't delete {name}. {error message}" · "Couldn't turn off {name}. {error message}" | `default&fail=mutations` + `/notifications?confirm=delete:chn_webhook` |
| Error: partial | N/A | — | — | — |
| Stale | N/A | — | — | — |
| Populated: delete | Open | Title, description, actions | See the copy table | `default` + `/notifications?confirm=delete:chn_webhook` |
| Last channel on | Deleting or turning off the only channel that's on | Adds the warning banner. Turning off uses the "Turn off all alerts?" title. | See the copy table | `notifications-one-channel` + `/notifications?confirm=off:chn_email` |
| Large data | 60-character channel name | The title wraps | — | `large` + `/notifications?confirm=delete:chn_email` |

| Element | Text |
| --- | --- |
| Title (delete) | Delete {name}? |
| Description (delete) | Alerts will stop going to this channel. Its delivery history stays in Alert history. |
| Title (turn off last) | Turn off all alerts? |
| Description (turn off last) | {name} is your only channel that's on. After you turn it off, nobody gets alerts. |
| Last-channel warning | This is your only channel that's on. After this, nobody gets alerts. |
| Primary button | Delete channel · Turn off channel |
| Dismiss | Cancel |

---

### 5.10 Alert messages (email and webhook)

These aren't screens, but they are the most-read surface of the product, so their content is specified here.

**Email digest** (Email Service `send_email` binding with HTML and plain text, or Microsoft Graph `sendMail` with the HTML body only; decision 58):

- **From:** Email Service: `ALERT_FROM`, for example `Credential expiry monitor <credential-alerts@{onboarded domain}>` (`ALERT_FROM_NAME` sets the name). Microsoft 365: the sender mailbox, with the display name set on that mailbox in Exchange.
- **Subject:** "Cloudflare credentials: " followed by the parts that apply, separated by commas, in this order: "{n} expired", "{n} need attention" ("1 needs attention"), "{n} expiring", "{n} source failing" (plural "sources failing"). Examples: "Cloudflare credentials: 1 expired, 2 expiring" · "Cloudflare credentials: 1 source failing" · "Cloudflare credentials: 1 needs attention, 1 source failing".
- **Body:**
  - **Credential section**, when there are credential alerts: heading "{n} credentials need action" (when n is 1: "1 credential needs action"), then one block per alert in urgency order. At most 50 blocks, then "And {n} more: {APP_URL}/?view=action".
  - **Source section**, when there are source alerts: heading "{n} sources have scan errors" (when n is 1: "1 source has scan errors"), then one block per source.
  - **Re-sent alerts** (an earlier delivery to this channel failed) are listed like any other block. If the digest includes any, a line above the footer says: "Includes {n} alerts that couldn't be delivered to this channel earlier."
  - Blocks per alert kind:

| Alert kind | Line 1 | Line 2 | Line 3 | Line 4 (links) |
| --- | --- | --- | --- | --- |
| `threshold` | "Expiring: {name}" | {Type label} · {scope}{ · {zone}} | "Expires {relative time} ({date} UTC)" | "View in dashboard" (`{APP_URL}/credentials/{id}`) · "Open in Cloudflare" |
| `expired` | "Expired: {name}" | Same as above | "Expired {relative time} ({date} UTC)" | Same as above |
| `attention` | "Needs attention: {name}" | Same as above | "Leak reported by {reporter} on {date} UTC", "Certificate renewal failing: {pack status}", or "Certificate never issued: {pack status}" (decision 64), then " · Expires {date} UTC" when `expiresAt` is set | Same as above |
| `source_failing` | "Source failing: {label}" | "{Account / User} source · {secret name}" | "{Resource, or "Every resource"} failed in {n} scans in a row: {error}" | "View sources" (`{APP_URL}/sources`) |

- **Footer:** "Sent by Credential expiry monitor after the scan at {time} UTC. Manage notifications: {APP_URL}/notifications".
- **Never included:** token values, client secrets, leak report URLs, webhook details.

**Webhook** (`POST`, `Content-Type: application/json`, `User-Agent: credential-expiry-monitor/1`, 10 s timeout,
success means any 2xx):

```json
{
  "type": "credential_expiry.digest",
  "version": 1,
  "scan_run_id": "run_01JF3Q8Z7K",
  "sent_at": "2026-12-10T18:00:07Z",
  "dashboard_url": "https://credential-expiry.example.gov/",
  "counts": { "expired": 1, "attention": 0, "expiring": 2, "source_failing": 0 },
  "alerts": [
    {
      "alert_id": "alr_01JF3Q90AB",
      "kind": "threshold",
      "threshold_days": 7,
      "status": "expiring",
      "reason": null,
      "resent": false,
      "expires_at": "2026-12-16T19:00:00Z",
      "days_left": 6,
      "credential": {
        "id": "crd_9K2M4P7Q1R5T8V3X",
        "type": "certificate",
        "name": "acme.example",
        "cloudflare_id": "3822ff90-ea29-44df-9e55-21300bb9419b",
        "scope": { "kind": "account", "id": "<account id>", "label": "NIST - Production" },
        "zone_name": "acme.example"
      },
      "dashboard_url": "https://credential-expiry.example.gov/credentials/crd_9K2M4P7Q1R5T8V3X",
      "cloudflare_url": "https://dash.cloudflare.com/<account id>/acme.example/ssl-tls/edge-certificates"
    }
  ]
}
```

Source alerts have `"kind": "source_failing"`, `"credential": null`, `"source": { "id", "label", "kind", "secret_name" }` (`secret_name` is null for a user token added on the Sources page, and the email says "User source · added on the Sources page"; decision 56), and null `expires_at`, `days_left`, and `cloudflare_url`. `resent` is true when an earlier delivery of the alert to this channel failed.

Headers added when configured: the custom auth header, and `X-Signature-256: sha256=<hex HMAC-SHA256 of the raw
body>`. Delivery errors are stored as "HTTP {status} {reason}" or "Timed out after 10 s". Note for operators (not UI
copy): Splunk HEC's `/services/collector/event` endpoint expects an `event` wrapper, so point the channel at the
raw endpoint, or confirm the format with the Splunk admins (open question 9).

### 5.11 Admins

Added after approval (decision 35). `ResourceListPage` "Admins", description "Admins can change channels,
thresholds, and mutes. Everyone else who can sign in can view the dashboard and run scans."

- **Admins:** a divided `LayerCard` list, one row per admin: email (+ `Badge` "You"), then "Set in ADMIN_EMAILS" or
  "Added by {email}, {date}", and "Last signed in {relative}" or "Hasn't signed in yet". Admins see "Add admin"
  (`primary`, opens a dialog with one email `Input`, help text "They also need to be allowed by the Cloudflare Access
  policy to sign in.") and "Remove admin" (`secondary-destructive`) on dashboard-added admins other than themselves.
  Remove asks first (`LayerDialog.Alert`: "Remove {email}?", "They can still view the dashboard and run scans, but
  can't change settings."). A note under the list: "Admins listed in deployment.json can't be removed here, so there's
  always at least one admin."
- **Viewers who've signed in:** everyone who has opened the dashboard and isn't an admin, newest first, with "Make
  admin" for admins. Empty: "No viewers have signed in yet".
- **Viewer role:** the "You have view-only access" banner; no Add, Remove, or Make admin buttons.
- **Mobile:** rows stack and buttons go full width.
- Toasts: "{email} is now an admin.", "{email} is no longer an admin.", "Couldn't make {email} an admin. Try again."
- Every change is in `audit_log` (`admin.add`, `admin.remove`).

### 5.12 Overview (decision 42)

**Job:** "Is anything about to break, and is the monitor doing its job?" The landing page at `/`.

**Layout (bento grid, decision 48):** each section ("Right now", "Activity") is one CSS grid of `LayerCard`s that span rows and columns so they fit together without gaps. Cards fill their cell (`h-full`) and push links and charts to the bottom, so stretched cards line up. Placement constants are at the top of the bento code in `src/pages/OverviewPage.tsx`.

- Header: "Overview" / "Expiry status for every monitored credential, and what the monitor did in the time range you choose." Freshness line on the left, **Scan all now** (primary, decisions 43 and 65) on the right, then `PageBanners`.
- **Right now** (snapshot, not affected by the time range). At 1280px and wider (12 columns):
  - **Need action** (hero, 3 columns × 2 rows): the count in `text-5xl`, a proportional bar (Need attention `bg-kumo-danger`, Expired `bg-kumo-danger/50`, Expiring `bg-kumo-warning`), one row per status with a matching swatch, a link to `/credentials?view=all&status=…`, and the count, then "Needs action in" with up to 4 type pages and their counts, and "View credentials". With nothing to do: "Nothing is expired, expiring, or needs attention."
  - Four stat cards in 2 rows beside it: Expire in the next 30 days (3 columns; not muted or disabled; "Next: {name}, {date}", "Sort by expiry"), No expiry date (2; "Review"), Monitored credentials (3; "{ok} of {n} sources OK · {n} muted", "All credentials"), Admins (2; "{n} viewers · {n} channels on", "Manage").
  - **Next to expire** (4 columns × 3 rows, on the right): heading with "View all" (`/credentials?view=all&sort=expires`), then up to 10 future expiries (not muted or disabled) with type, scope, status badge (when not OK), and relative time.
  - **By type** (8 columns, under the stat cards): heading inside the card, then the table with one row per type page: Total, Need action (danger text when > 0), Next 30 days, No expiry.
- **Activity**, with the time range picker on the right of its heading. The note repeats the range ("… in the last 7 days."). At 1280px:
  - **Notifications** (7 columns): "Notifications sent" count (digest emails and webhook calls), "{n} alerts delivered · {n} failed", "Alert history" at top right, and the sent/failed chart.
  - **Alerts** (3 columns), **Scans** (2 columns), and **OAuth users** (2 columns, decision 63) under it: alerts by kind; "All succeeded · {n} new · {n} removed", or the partial and failed counts; the number of people who used OAuth in the range with "{n} changes" (or "No sign-ins"), "{n} Access apps to review" when managed OAuth has findings, and "Kept for 8 days" when the range starts before the kept data; or "—" with "After the next scan" (no audit log read yet) or "Needs Account Settings Read". It links to OAuth (5.15), or to `#managed-oauth` when there are apps to review but no sign-ins.
  - **API token requests** (5 columns × 2 rows, on the right): the count, "{n} tokens used · {n} failed" (or "Needs Account Settings Read" with the explanation), the succeeded/failed chart, the 8-day retention note when the range starts earlier, and the 5 most used tokens.
- **1024–1279px** (6 columns): the hero spans 2 rows beside the 4 stat cards (2 columns each); Next to expire is full width with its list in 2 columns; By type full width. Activity: Notifications full width, then Alerts, Scans, and OAuth users (2 columns each), then API token requests full width.
- Charts are hand-drawn SVG (`src/components/BarChart.tsx`, no chart library): stacked bars in `fill-kumo-brand` and `fill-kumo-danger`, a legend, a native tooltip per bar, axis labels on round local times sized to the chart's width, an empty message ("No notifications in this range"), and an sr-only table of the non-empty buckets. Buckets: 1 minute up to 1 hour, 5 minutes up to 6 hours, 15 minutes up to 24 hours, 1 hour up to 7 days, 6 hours up to 31 days, then 1 day. Usage uses at least 1 hour.

**Time range picker** (`src/components/TimeRangePicker.tsx`; decisions 42, 44, and 49), laid out like the Cloudflare dashboard's. A secondary `Button` with `CalendarBlankIcon` and the range label opens a `Popover` about 496 × 516 px (`w-[min(31rem,calc(100vw-2rem))]`; it scrolls within the available height on short screens). The popover's content (`src/components/time-range/`) is lazy-loaded the first time the button is hovered, focused, or opened, with a skeleton while it loads. From top to bottom:

- **Custom range bar**: a borderless, full-width `Input` (placeholder "Custom range: 3h, yesterday 9am to now…", inset focus ring) with a divider under it. Durations stay relative to now ("3h", "90 minutes", "last 2 days", "last week"; stored as `?range=3h`). Anything else is read by `chrono-node` (English only): "yesterday 9am to now", "since Monday" (a weekday alone means the most recent one), "Dec 3 to Dec 5", "today", "6 hours ago". A date without a time covers the whole day (midnight to 11:59 PM). A note appears under the input only while typing: "Press Enter for {range}", or after Enter on unreadable text, "Couldn't read that range. Try 3h, yesterday 9am to now, or Dec 3 to Dec 5." (Screen readers always get the examples through `aria-describedby`.) Typing also updates the calendar and the Start and End fields.
- **Calendar and presets** side by side: the Kumo `DatePicker mode="range"` in a column sized to the calendar (future days disabled; filled month arrows; days are converted to and from the chosen time zone), and the dashboard's 8 presets as ghost buttons (Last 30 minutes, 1 hour, 6 hours, 12 hours, 24 hours, 7 days, 14 days, 30 days; the current one is pressed and tinted `bg-kumo-tint`). Below 640px the presets go under the calendar in 2 columns. Older links with `?range=72h` or `21d` still work as typed durations.
- **Start** and **End**: subtle labels above segmented date-time fields (`react-aria-components` `DateField`, `granularity="minute"`, locale `en-CA` with `hourCycle={24}`), shown like the dashboard's "2026-12-10 07:28" with a `CalendarDotsIcon` in front, styled like Kumo's `Input` (`bg-kumo-control`, `ring-kumo-line`, focus ring `ring-kumo-focus/50`, invalid `ring-kumo-danger`; the focused segment uses `bg-kumo-brand/20`). Type digits or use the arrow keys in each segment.
- **Footer row**: the time zone switch on the left, a Kumo `Radio.Group appearance="segmented"` ("Local (EST)" and "UTC", with a visually hidden "Time zone" legend), and **Apply** (primary) on the right. The time zone choice is remembered in the browser (`localStorage` `cem.timeZone`) and applies to the picker, the range label (custom ranges end in " UTC"), the Activity note ("Times are in UTC." with presets), the chart axis labels, tooltips, and tables, and the chart buckets (the API's `offset` is 0 in UTC).
- Apply errors (shown above the footer): "Enter a start and an end.", "The start has to be before the end.", "Choose a range of 365 days or less." Presets and typed durations stay relative to now; Apply and typed dates set a fixed `from` and `to`.

**States:** loading = card and chart skeletons (previous data stays while a new range loads); error = `ErrorBanner` "Couldn't load the overview"; no usage = the usage card explains that usage comes from audit logs and needs Account Settings Read.

**Below 1024px (2 columns):** the hero and every list, table, and chart are full width; stat cards pair up. By type hides Next 30 days and No expiry below 640px.

**Counting rules:** "Notifications sent" counts messages: a digest marks all its deliveries with the same channel and time, so each (channel, attempted at) pair is one message. "Alerts delivered" counts alert deliveries (one alert counts once per channel). "visitedInRange" is only returned when the range ends now, because only each person's latest visit is kept.

### 5.13 Credential type pages (decision 41)

The All credentials screen (5.1) with a fixed set of types. Same tabs, filters, table, sorting, pagination, and URL
parameters. Differences:

| Page | Route | Types | Description |
| --- | --- | --- | --- |
| Account API tokens | `/account-tokens` | `account_token` | API tokens owned by each Cloudflare account. Account members with the right role can see and change them. |
| User API tokens | `/user-tokens` | `user_token` | API tokens that belong to individual people. Only each token's owner can see or change them. |
| Access service tokens | `/service-tokens` | `service_token` | Access service tokens that let services and devices reach Access applications without a user login. |
| Edge certificates | `/edge-certificates` | `certificate` (universal and advanced packs), `custom_certificate`, `custom_hostname_certificate` | Universal, advanced, custom, and custom hostname (SSL for SaaS) certificates that Cloudflare serves to visitors. Cloudflare renews all of them except custom certificates. |
| Origin certificates | `/origin-certificates` | `origin_certificate`, `aop_certificate` | Origin CA certificates installed on origin servers, and the Authenticated Origin Pulls certificates Cloudflare presents to them. Cloudflare doesn't renew these. |
| mTLS certificates | `/mtls-certificates` | `client_certificate`, `mtls_certificate`, `access_certificate` | API Shield client certificates, account mTLS certificates for Worker bindings and origin pulls, and Access mTLS root CAs. |
| Gateway certificates | `/gateway-certificates` | `gateway_certificate` | Root CAs that Gateway uses to inspect HTTPS traffic. Every device that's inspected has to trust the active certificate. |

- The Type filter shows only the page's types, and is hidden on pages with one type.
- The column chooser offers only columns that apply: token pages get Scope, Last used, Usage, Permissions, Created, Modified, Created by; Access service tokens get Scope, Last used, Created; certificate pages get Scope and Created. Choices for other columns are kept for other pages.
- Empty "All" view: "No {noun} found" with a page-specific description (for example "Nobody has added their user API tokens yet. Each person adds a read-only user token as a source.") and "View sources".
- **User API tokens** always shows an `ActionBanner` (secondary, `UserIcon`): title "Each person adds their own user API tokens", description "Cloudflare only shows a user's API tokens to that user, so nobody else can list them: not account admins, and not this dashboard. To monitor yours, create a read-only user API token (API Tokens Read and User Details Read) and add it as a source. {covered} of {members} account members are covered." Actions "Add your user API token" (→ `/sources?add=user`, hidden when the signed-in user already has a user source; same label as on Sources) and "View coverage" (→ `/sources`).
- **Access service tokens** shows an `ActionBanner` (secondary, `InfoIcon`) when an Access application with managed OAuth has a finding (decision 61): title "{app} has managed OAuth settings longer than recommended" (one app) or "{n} Access applications have managed OAuth settings longer than recommended", description "Managed OAuth lets CLIs and AI agents sign in to Access applications for a person, instead of using a service token. Cloudflare doesn't list those sign-ins, so they aren't on this page. The OAuth page shows each application's settings and what to change.", action "View OAuth settings" (→ `/oauth#managed-oauth`, which scrolls the section into view; decision 63). No notice otherwise.
- Other pages show a secondary `Banner` when a source's token can't read one of the page's optional resources (403): "Some {noun} can't be checked" / "Add {permissions} to {secret names} to include them. Editing a token's permissions keeps its value, so nothing else changes. Then select Scan now."
- The detail page (5.2) for uploaded and issued certificates shows: Certificate ID, Kind, Zone, Account, Hosts (or Common name), Issuer, Validity, Signature, Serial number, CA certificate, In use (Gateway), Cloudflare status. Banners and How to renew steps are specific to each type (`src/pages/detail/copy.tsx`).

### 5.14 Email delivery dialog (decision 58)

**Purpose:** Let an admin send alert email through the organization's Microsoft 365 tenant, or back through
Cloudflare Email Service, without a code change or deploy, and prove it works before saving.
**Primary action:** "Save". **Secondary action:** "Send test".

#### Wireframe (desktop, 1440px)

```text
┌ Email delivery ────────────────────────────────────────────────────────────────────────────┐
│ How email channels send their digests. The client secret is stored encrypted and never     │
│ shown again.                                                                               │
│                                                                                            │
│ Send with                                                                                  │
│ ┌ ◉ Microsoft 365 ─────────────────────────┐ ┌ ○ Cloudflare Email Service ───────────────┐ │
│ │ Sends from a mailbox in your             │ │ Sends from credential-alerts@acme.example │ │
│ │ organization's Microsoft 365 tenant…     │ │ through the Worker's Email Service…       │ │
│ └──────────────────────────────────────────┘ └───────────────────────────────────────────┘ │
│ Microsoft 365 cloud   [ Global or GCC | GCC High | DoD ]                                   │
│ Directory (tenant) ID      [______________________________________________________]        │
│ Application (client) ID    [______________________________________________________]        │
│ Client secret         Set [Replace]                                                        │
│ Sender mailbox        [________________]   Client secret expires [mm/dd/yyyy]              │
│ ▸ Set up Microsoft 365                                                                     │
│                                                                                            │
│ [✈ Send test]  Sends a test email to alex.morgan@example.com.                              │
│ ┌ Banner (error), after a failed test ─────────────────────────────────────────────────┐   │
│ │ Test email failed                                                                    │   │
│ │ Microsoft 365 didn't let the app send as … (ErrorAccessDenied). Assign it            │   │
│ │ Application Mail.Send for this mailbox in Exchange Online; a new assignment can take │   │
│ │ up to 2 hours.                                                                       │   │
│ └──────────────────────────────────────────────────────────────────────────────────────┘   │
│                                                                      [Cancel]  [Save]      │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

#### Mobile differences (390px)

- The dialog is a sheet. The two provider cards stack, and the field pairs become one column.
- The setup commands scroll sideways inside their code block (the bordered box scrolls, not its wrapper).

#### Component map

| Region | Kumo component | Variant / key props | Notes |
| --- | --- | --- | --- |
| Dialog | `LayerDialog.Root` + `Content size="lg"` | `dismissDisabled` while saving or testing | — |
| Send with | `Radio.Group appearance="card"` | Horizontal from 640px. "Cloudflare Email Service" is `disabled` when the Worker has no `EMAIL` binding ("Not available: this Worker has no Email Service binding.") or no `ALERT_FROM` ("Can't send: the ALERT_FROM Worker variable isn't set."), unless it's the saved provider | — |
| Cloud | `Radio.Group appearance="segmented"` | Global or GCC (`login.microsoftonline.com`, `graph.microsoft.com`), GCC High (`login.microsoftonline.us`, `graph.microsoft.us`), DoD (`login.microsoftonline.us`, `dod-graph.microsoft.us`) | Microsoft 365 only, like the fields below |
| IDs, sender, expiry | `Input` ×4 | The two IDs each get a full-width row, so a whole GUID is visible; sender and expiry share a row (`items-start`). `readOnly` while busy (not `disabled`, which drops focus), `aria-invalid` with an error, and the form is `noValidate` so the dialog's own messages show. Expiry is `type="date"`: "Client secret expires", required with a new secret (decision 59), description "From Certificates & secrets in Entra. This page warns 30 days before."; "Client secret expires (optional)" while the stored secret is kept | — |
| Client secret | `SensitiveInput`, or "Set" + `Button size="sm"` "Replace" (`aria-label="Replace client secret"`) when a secret is stored | The field comes back when the tenant, app, or cloud changes ("The tenant, app, or cloud changed, so enter the secret again."). Replace clears the expiry date (a new secret has its own) and focuses the new field. A secret Microsoft rejects is cleared, so the field is a plain input again | Never prefilled |
| Setup steps | `Collapsible` "Set up Microsoft 365" | Open when Microsoft 365 was never set up. Numbered steps; the Exchange Online PowerShell commands are a `Code.Block lang="bash"` that fills in the client ID and sender as they're typed | — |
| Send test | `Button` + text, then `Banner size="sm"` (`CheckCircleIcon` or `WarningCircleIcon`) | Inside an `aria-live="polite"` region, which also says "Sending a test email…" or "Checking the settings with Microsoft…" while busy | Like the channel dialog (5.9.1) |
| Save error without a field | `Banner variant="error" size="sm"` in `role="alert"` | Last in the form, next to Save | For example Conditional Access (AADSTS53003) or `502 microsoft_unavailable` |
| Actions | `LayerDialog.Actions` + one `LayerDialog.Action` "Save" | `dismissLabel="Cancel"`, `loading` | Kumo allows exactly one `Action` |

#### Setup steps (copy)

1. Create a shared mailbox for the sender, for example credential-alerts@ your domain (Exchange admin center > Recipients > Mailboxes > Add a shared mailbox). Shared mailboxes don't need a license.
2. In the Microsoft Entra admin center, go to App registrations > New registration. Name it Credential expiry monitor, single tenant, no redirect URI. Copy the Application (client) ID and Directory (tenant) ID into the fields above.
3. Under Certificates & secrets, select New client secret. Copy its Value (not the Secret ID) and note when it expires.
4. Don't add Mail.Send under API permissions: that lets the app send as anyone in the organization. Instead, an Exchange admin allows it to send only as the sender mailbox, with RBAC for Applications in Exchange Online PowerShell. Use the Object ID from Enterprise applications, not App registrations: `Connect-ExchangeOnline`, `New-ServicePrincipal -AppId … -ObjectId … -DisplayName "Credential expiry monitor"`, `New-ManagementScope -Name "Credential expiry monitor sender" -RecipientRestrictionFilter "PrimarySmtpAddress -eq '<sender>'"`, `New-ManagementRoleAssignment -App … -Role "Application Mail.Send" -CustomResourceScope "Credential expiry monitor sender"`, `Test-ServicePrincipalAuthorization -Identity … -Resource <sender>`. The last command should show InScope True. A new assignment can take up to 2 hours to apply.
5. Recommended: an Exchange admin adds a mail flow rule that rejects messages from the sender mailbox to recipients outside your organization. Microsoft 365 has no recipient allowlist for apps, so this keeps alerts to your own staff even if an admin account here is misused.
6. Select Send test below. When the test arrives, select Save.

#### States

| State | Trigger | What the user sees | Fixture |
| --- | --- | --- | --- |
| First setup | Microsoft 365 never saved | Empty fields, secret field shown, setup steps open | `notifications-no-email-binding` |
| Edit | Microsoft 365 saved | Fields prefilled, "Set [Replace]", steps closed | `notifications-m365` |
| Expiry missing | A new client secret without its expiry date (decision 59), on Save or Send test | Error under the expiry field, which gets focus: "Enter when this secret expires. Certificates & secrets in Entra shows it." A past date: "That date has passed, so this secret has expired. Create a new one in Entra." | any, Replace without a date |
| Client-side errors | Save or Send test with a field empty or an invalid sender | Field errors: "Enter the Directory (tenant) ID." · "Enter the Application (client) ID." · "Enter the mailbox address emails come from." (empty) or "Use only letters, numbers, and . _ + - before the @, for example credential-alerts@agency.gov." · "Paste the client secret's Value." (The Worker applies the same sender rule: the address goes into the Graph URL and the PowerShell commands.) | any |
| Microsoft rejects the sign-in | `422 validation` from Save or Send test | Error under the field: tenant ("Microsoft can't find this tenant. Check the Directory (tenant) ID and the cloud."; AADSTS 90002, 900023, 90013), app ("This app isn't registered in the tenant. Check the Application (client) ID."; 700016), or secret ("Microsoft rejected the client secret. Paste the secret's Value, not its Secret ID."; 7000215; expired: 7000222) | tenant containing `bad`, secret containing `bad` |
| Wrong cloud | AADSTS500011 (usually GCC High and DoD mixed up) | Error under the cloud control, and its checked option is focused: "Microsoft Graph for this cloud isn't available in the tenant. Check the Microsoft 365 cloud (GCC High or DoD)." | tenant containing `wrongcloud` |
| Cloudflare refused | Cloudflare chosen without the binding or `ALERT_FROM` | Error under "Send with", and its checked option is focused | `notifications-no-sender`, then Save |
| Microsoft unavailable | Network error, timeout, 5xx, or 429 from Microsoft on Save | `502 microsoft_unavailable`: the save error banner, "{message}. Try again in a minute." (Send test shows it in the test result) | tenant containing `down` |
| Too many tests | 20 tests (channel and email delivery together) by this admin in 10 minutes | `429 too_many_tests`: "You've sent 20 tests in the last 10 minutes. Wait a few minutes, then try again." | `notifications-tests-limited` |
| Sign-in blocked by policy | `422 microsoft_signin_failed` (AADSTS53003) | Save error banner: "A Conditional Access policy in your tenant blocked the app's sign-in (AADSTS53003). Ask your Entra admin to allow this app's workload identity to sign in from Cloudflare's network, or exclude it from the policy." | tenant containing `blocked` |
| Test fails to send | `TestResult.ok = false` | Error banner under Send test. 403: "Microsoft 365 didn't let the app send as {sender} (ErrorAccessDenied). Assign it Application Mail.Send for this mailbox in Exchange Online; a new assignment can take up to 2 hours." 404: "{sender} isn't a mailbox in this Microsoft 365 tenant ({code})." | sender containing `noperm` |
| Test sent | `TestResult.ok = true` | Banner "Test email sent to {email}" / "Check that it arrived, then save." | any |
| Saved | `200` | Dialog closes; toast "Email now goes out through Microsoft 365 from {sender}." or "Email now goes out through Cloudflare Email Service." | any |

#### Interactions

- Save sends `PUT /api/settings/email`. For Microsoft 365 the server gets a client-credentials token first, so a wrong tenant, app, or secret can't be saved. It can't check sending rights without sending, so the steps ask for a test first.
- Send test sends `POST /api/settings/email/test` with `{draft}` (the unsaved form) to the admin's own email. A stored secret is used for the draft only when the tenant, app, and cloud are unchanged. A tenant, app, secret, or cloud that Microsoft rejects comes back as `422 validation` under that field, as on Save; sender problems (403, 404) and outages come back in the test result.
- Closing the dialog clears the pasted secret and the mutation state, so it doesn't stay in memory.
- Switching to Cloudflare keeps the Microsoft 365 settings (and secret), so switching back needs no re-entry.
- Focus after a result (Save and Send test blur while loading): the first field with an error in form order (for "Send with" and the cloud, the checked option; "Replace" when the stored secret is the problem), otherwise the save error banner (`tabIndex={-1}`), scrolled into view. After a test, focus returns to Send test and the result is scrolled into view.

### 5.15 OAuth (decision 63)

**Purpose:** Show who signs in to the Cloudflare API with OAuth (the cf CLI, Wrangler, MCP servers) in the monitored
accounts, and which Access applications issue OAuth tokens to CLIs and AI agents (managed OAuth, decision 61). Neither
has an expiry date the monitor can read, so they aren't credentials, aren't on All credentials, and don't send alerts.
**Primary action:** none; the page is for review. **Secondary actions:** Scan now, View changes (a person's recent
changes, in a dialog), "Manage OAuth authorizations" (external), "Edit in Cloudflare" on an app with a finding.

**Layout (decision 68):** the page uses the same patterns as Sources' "Tokens in the audit logs that aren't monitored"
(5.12). Each section is a heading and a full-width description (decision 69), then **one full-width `LayerCard`** holding a
`Table` from 1280px, or a divided list below 1280px. Both tables have the same minimum width (900px, scrolling
sideways below it), the same breakpoint, and the same first-column width (24%), so their left columns and right
edges line up. Every column header fits on one line at 1280px (a 940px table) and wider. Row details that don't fit
in a cell go in a dialog opened from a ghost button, like "View errors" on Sources' Recent scans.

#### Wireframe (desktop, 1440px)

```text
│  OAuth                                                                                                               │
│  Who signs in to the Cloudflare API with OAuth, and Access applications that issue OAuth tokens to CLIs and AI     │
│  agents. OAuth sign-ins don't have expiry dates the monitor can read, so they aren't credentials and don't send   │
│  alerts.                                                                                                             │
│  ✓ Last scanned 59 minutes ago · Next scan at 7:00 PM EST                                       [⟳ Scan now]       │
│                                                                                                                      │
│  Cloudflare API sign-ins                                                                                             │
│  People who used an OAuth sign-in in the monitored accounts in the last 7 days, such as npx cf auth login,         │
│  wrangler login, or an MCP server, from the accounts' audit logs. Cloudflare doesn't list OAuth authorizations or  │
│  when they end; each person can see and revoke theirs in Manage OAuth authorizations ↗ on their profile.           │
│  ┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────┐  │
│  │ Person                  Clients                        Accounts          IP addresses            Requests    │  │
│  ├──────────────────────────────────────────────────────────────────────────────────────────────────────────────┤  │
│  │ alex.morgan@example.com cf CLI 1.1.0 · 148 requests    Acme - Production 203.0.113.10 · External 211 requests│  │
│  │ Last seen 1 hour ago    Wrangler 4.130.0 · 63 requests Acme - Staging    198.51.100.4 · External 37 changes  │  │
│  │                                                                                                  2 failed    │  │
│  │                                                                                                  View changes│  │
│  ├──────────────────────────────────────────────────────────────────────────────────────────────────────────────┤  │
│  │ sam.lee@example.com     Wrangler 4.128.0 · 42 requests Acme - Production 192.0.2.44 · External   42 requests │  │
│  │ Last seen 20 hours ago                                                                           3 changes   │  │
│  │                                                                                                  View changes│  │
│  ├──────────────────────────────────────────────────────────────────────────────────────────────────────────────┤  │
│  │ Unknown user            mcp-remote/0.1.29              Acme - Staging    2001:db8::51 · External 12 requests │  │
│  │ 9ba07c65…dcf5715c ⧉     · 12 requests                                                                        │  │
│  │ Last seen 2 days ago                                                                                         │  │
│  └──────────────────────────────────────────────────────────────────────────────────────────────────────────────┘  │
│                                                                                                                      │
│  Access applications with managed OAuth                                                                            │
│  (description and table below)                                                                                       │
```

The wireframe shows 1440px (a 1100px table). A client's request count and an IP address's network wrap as a whole after the name or address when they don't fit, as "mcp-remote/0.1.29 · 12 requests" does here. "View changes" is the ghost button.

**Cloudflare API sign-ins (decision 68):** one `LayerCard className="p-0"` with a `Table layout="fixed"
className="min-w-[900px]"` in an `overflow-x-auto` wrapper, shown from 1280px (`hidden xl:block`), and a second
`LayerCard` with a divided list below 1280px (`xl:hidden`). One row per person, most recently seen first. Cells are
`align-top`; the header is `Table.Header variant="compact"`. Both cards (table and list) are `text-pretty`, so a wrapped value doesn't leave
a short last word alone, and lists inside a cell (clients, accounts, IP addresses, and managed OAuth's allowed clients) have 4px between items
(`gap-1`; `OverflowList spaced`), so an item that wraps doesn't read as two (implementation review, 2026-12-17).

| Column | Width | Content |
| --- | --- | --- |
| Person | 24% | The email (`font-medium`; it wraps after its dots and @ with `Breakable`, and mid-word only as a last resort with `break-words`), or "Unknown user" (`text-kumo-subtle`) and the user ID as `InlineCopyText` when no audit event had the email. Then "Last seen {relative}" in `text-kumo-subtle` (`RelativeTime`, with the absolute-time tooltip). The ID's copy button is named "Copy user ID {short ID}" (`labels.copyAction`) |
| Clients | 24% | One line per client, most used first: the client name, then " · {n} requests" in `text-kumo-subtle` with `whitespace-nowrap`, so a line breaks after the name and never inside the count. "No user agent" when the client is empty |
| Accounts | 16% | One account per line (`OverflowList visible={3} lines`, "Show all {n} accounts"). The header is always plural, as on Sources |
| IP addresses | 20% | One address per line (`OverflowList visible={3} lines`, "Show all {n} IP addresses"), each followed by " · {network}" ("External", "Cloudflare Worker", …) in `text-kumo-subtle` with `whitespace-nowrap`, so a line breaks after the address and never inside the network's name |
| Requests | the rest (16%) | "{n} requests", then "{n} changes" and "{n} failed" in `text-kumo-subtle`, each on its own line (a zero part is left out), then "View changes" (`Button variant="ghost" size="sm"`, only when the person has recent changes) |

- "View changes" is pulled 8px to the left (`-ml-2` on a flex wrapper), so its label lines up with the text above it.
  It has the accessible name "View changes by {email}" (or "by unknown user {first 8 characters of the
  ID}") through sr-only text, because every row has the same visible label. It opens the recent changes dialog and
  sets `?changes={userId}`.
- The first 10 people are shown, then "Show all {n} people" (`Button variant="secondary"`) under the card, which moves
  focus to the 11th row: `data-revealed="oauth-people"` and `tabIndex={-1}` on that `Table.Row` and on the list item,
  with an inset focus ring (`focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-kumo-brand`), exactly
  like Sources' unknown tokens (`useFocusRevealed`, `src/lib/focus.ts`). The API returns up to 200.
- "Changes" are requests the audit logs record as create, update, or delete. Cloudflare logs some reads made with
  `POST` (D1 queries) as create, so the recent changes dialog shows what they were.
- Under the card, for accounts in state `no_permission`: "The audit logs of {accounts} aren't read because {its source
  doesn't / their sources don't} have Account Settings Read." For `failing`: "The audit logs of {accounts} couldn't be
  read in the last scan. Sources shows the error." With more than 200 people: "Only the 200 most recent people are
  shown."

**Recent changes dialog (decision 68):** `LayerDialog.Root`, always rendered, `open` when `?changes=` names a listed
person who has recent changes (otherwise closed), with `LayerDialog.Content size="lg"`:

- Title: "Recent changes · {email}" (or "Recent changes · Unknown user").
- Description: "The {shown} newest of {total} changes in the last 7 days." when there were more than are shown,
  otherwise "{n} changes in the last 7 days." ("1 change in the last 7 days." for one).
- Body: up to 10 changes, newest first, as an `ol` (no bullets, `gap-3`). Each item: the audit log's action
  (`font-medium`; "{method} request" when there's none) with "HTTP {status}" in `text-kumo-danger` beside it when it
  failed; the method and path in mono (`text-[0.9em]`, `wrap-anywhere`) with the account ID shortened to
  `/accounts/…/` (the full path in `title`); then, in `text-kumo-subtle`, the relative time, the account (only when the
  person used several), the client, and the IP, joined with " · ".
- The times are keyboard-focusable (`RelativeTime focusable`), because no detail page shows the absolute time.
- No action buttons: the dialog closes with its close button or Esc, which removes `?changes=` and returns focus to
  the button that opened it. Opened from the URL, focus goes to that person's View changes button
  (`data-changes-for`, set in `onOpenChangeComplete`), in whichever of the table and the list is showing.

**Access applications with managed OAuth (decision 61)**, under the sign-ins (`#managed-oauth`; moved from Sources):

```text
│  Access applications with managed OAuth                                                                            │
│  Managed OAuth lets CLIs and AI agents sign in to an Access application as a person. Each sign-in gets a short-   │
│  lived access token and a refresh token that keeps it signed in until the grant session ends, and anyone who      │
│  copies that refresh token can use the app until then. Cloudflare doesn't list these sign-ins, so this checks     │
│  each application's settings against Cloudflare's recommendation: access tokens of 5 to 15 minutes, grant         │
│  sessions of 1 to 2 weeks.                                                                                         │
│  ┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────┐  │
│  │ Application                Grant session    Access token   Allowed clients          What to do               │  │
│  ├──────────────────────────────────────────────────────────────────────────────────────────────────────────────┤  │
│  │ Acme CLI gateway           ⚠ about 30 days  15 minutes     Any localhost client     ⚠ Longer than recommended│  │
│  │ cli.acme.example             (730h)                        Any loopback (127.0.0.1) Shorten the grant session│  │
│  │ Self-hosted application                                    client                   duration to 2 weeks or   │  │
│  │ Acme - Production                                                                   less. Change it under …  │  │
│  │                                                                                     Edit in Cloudflare ↗     │  │
│  ├──────────────────────────────────────────────────────────────────────────────────────────────────────────────┤  │
│  │ Docs MCP server            7 days (168h)    5 minutes      https://playground.ai.   ✓ As recommended         │  │
│  │ mcp.acme.example                                           cloudflare.com/*                                  │  │
│  │ MCP server                                                 Device sign-in (device                            │  │
│  │ Acme - Production                                          authorization grant) on                           │  │
│  └──────────────────────────────────────────────────────────────────────────────────────────────────────────────┘  │
```

"What to do": with a finding, the badge "Longer than recommended", then "Shorten the grant session duration to 2
weeks or less." and/or "Shorten the access token lifetime to 15 minutes or less.", then "Change it under Advanced
settings > Managed OAuth." and the external link "Edit in Cloudflare" to the app's own settings page (`cloudflareUrl`,
new tab; sr-only " {app} in {account} (opens in a new tab)"). Without one, the badge "As recommended". Viewers see
the same; the change is made in Cloudflare, not here. Below 1280px each app is an item in one divided `LayerCard`:
name, domain, type, and account, then the badge, then the three settings as a label and value list, then the fix and
link.

Setting names (decision 68, which changes the UI review of 2026-12-17): the list labels and the fix text use
Cloudflare's full names, Grant session duration and Access token lifetime. The **table headers** are "Grant session"
and "Access token", because the full names need 177px and 168px and wrapped onto two lines at 1280–1440px. The values
are durations, and the full names appear in the same row's fix text.

#### Mobile differences (390px)

- Scan now goes under the freshness line.
- Below 1280px, the sign-ins table becomes a divided list in one `LayerCard` (`divide-y divide-kumo-hairline`), like
  the managed OAuth list and Sources' unknown tokens. Each item (`px-4 py-3`, `gap-2.5`): the email as an `h3` (14px,
  `font-medium`) or "Unknown user" and the ID; "Last seen {relative}" in `text-kumo-subtle`; a `dl` with a fixed label
  column (6rem below 640px, 7rem from 640px, so values line up from person to person) in the table's order: Clients,
  Account or Accounts, IP address or IP addresses (with their network), Requests ("{n} requests · {n} changes · {n}
  failed", zeros left out, each part kept whole); then "View changes" (ghost, `sm`, aligned to the start).
- Below 1280px, the managed OAuth table becomes the divided list described above (UI review 2026-12-17).
- The recent changes dialog takes the full width, as every `LayerDialog` does on mobile.

#### Component map

| Region | Kumo component / block | Variant / key props | Notes |
| --- | --- | --- | --- |
| Page layout | `ResourceListPage` block | `title`, `description` | `src/pages/OAuthPage.tsx`, lazy-loaded |
| Freshness and Scan now | Same as 5.12 | — | Scan now runs a full scan, which reads the audit logs and the Access applications |
| Sign-ins table (from 1280px) | `LayerCard className="hidden p-0 xl:block"` + `Table layout="fixed" className="min-w-[900px]"` in an `overflow-x-auto` wrapper | `Table.Header variant="compact"`, cells `align-top`; `colgroup` 24% · 24% · 16% · 20% · the rest (`SignInsColumns`, shared with the skeleton) | Columns as in the sign-ins table above; replaces the per-person cards (decision 68) |
| Sign-ins list (below 1280px) | `LayerCard className="p-0 xl:hidden"` + `ul` (`divide-y divide-kumo-hairline`) | Items `px-4 py-3`, `gap-2.5` | Each item has an `h3` and a `dl`; the `li` is the focus target after Show all |
| View changes | `Button` | `variant="ghost"`, `size="sm"` | sr-only " by {person}"; sets `?changes=` |
| Recent changes dialog | `LayerDialog.Root` + `LayerDialog.Content` + `LayerDialog.Title` + `LayerDialog.Description` + `LayerDialog.Body` | Content `size="lg"`; Root `open` from `?changes=` | Always rendered (kumo-design `dialog-rendering`); same pattern as Sources' scan errors dialog (`?run=`, `src/pages/sources/dialogs.tsx`) |
| Show all | `Button` | `variant="secondary"` | After 10 people |
| Sign-ins, none | `Empty` | `size="sm"`, `SignInIcon` | "No OAuth sign-ins in the last 7 days" |
| Sign-ins, unavailable | `Banner` | `variant="secondary"` | "Can't check the audit logs" |
| Accounts, IP addresses | `OverflowList` (`src/components/OverflowList.tsx`, shared with 5.2) | `visible={3}`, `lines`, `spaced` | The Show all trigger is left-aligned (`text-left`), so it lines up with the items when it wraps |
| Unknown user ID | `InlineCopyText` | `labels={{ copyAction: "Copy user ID {short ID}" }}` | Shows the short ID; copies the full ID |
| Profile link | `Link` | external, new tab, sr-only "(opens in a new tab)" | `https://dash.cloudflare.com/?to=/profile/access-management/authorization` |
| Managed OAuth (decision 61) | `LayerCard className="hidden p-0 xl:block"` + `Table layout="fixed" className="min-w-[900px]"` in an `overflow-x-auto` wrapper (a divided list below 1280px) | `Table.Header variant="compact"`, cells `align-top` | Columns as shares of the width (decision 68): Application 24% (name, domain, type, account, each on its own line) · Grant session 14% · Access token 13% · Allowed clients 22% (one item per line; "Dynamic registration off" when off) · What to do the rest. Names, domains, and redirect URIs wrap after their dots and slashes (`Breakable`, `src/components/Breakable.tsx`) instead of mid-word or at a hyphen: each piece without spaces is an `inline-block` that breaks inside only when it's wider than the column, there's no break between the two slashes of `//`, and a final piece shorter than 3 characters stays with the one before it, so `…/*` stays together (decision 68). A duration keeps its readable part whole ("about 30 days" / "(730h)"). A value with a finding has `WarningCircleIcon` (`text-kumo-warning`, `aria-hidden`, the same icon as the badge, aligned to the first line with `h-lh`) and sr-only "(longer than recommended)". The list items use a `dl` (label in `text-kumo-subtle`, value) for the settings. `src/pages/oauth/ManagedOAuth.tsx` |
| Managed OAuth badge | `Badge` | `variant="warning"` + `WarningCircleIcon` "Longer than recommended", or `variant="success"` + `CheckCircleIcon` "As recommended" (`OAuthSettingsBadge`) | — |
| Managed OAuth, none | `Empty` | `size="sm"`, `ShieldCheckIcon` | "No Access application uses managed OAuth" |
| Managed OAuth, unavailable | `Banner` | `variant="secondary"` | "Can't check managed OAuth" |

#### States

| State | Trigger | What the user sees | Copy | Fixture |
| --- | --- | --- | --- | --- |
| Loading | First load | A skeleton shaped like the sign-ins section: the heading, 2 description lines, then the card. From 1280px the card holds the table header and `SkeletonRows columns={5} rows={3}` with the same `colgroup` as the table, so nothing shifts when the data loads; below it, 3 list items with 3 `SkeletonLine`s each (widths are percentages) | (screen reader) "Loading OAuth" | `loading` |
| Error | `GET /api/oauth` fails | `ErrorBanner`. When `/api/status` fails too, the freshness line is left out instead of staying a skeleton (Sources does the same) | Title "Couldn't load OAuth" | `error` |
| Sign-ins: listed | People used OAuth in the window | The table (from 1280px) or the list | As above | `default` |
| Sign-ins: one person | One person used OAuth (the lab today) | One full-width row; the card's right edge lines up with the managed OAuth table's | As above | `oauth-signins-one` |
| Sign-ins: none | No OAuth requests in the window | `Empty size="sm"` | "No OAuth sign-ins in the last 7 days" | `oauth-signins-none` |
| Sign-ins: not checked yet | No scan has read any account's audit logs (`checked = false`) | Text | "OAuth sign-ins appear after the next scan of all credentials. Select Scan now to check them now." | `empty` |
| Sign-ins: unavailable | Every account's audit logs were refused (no Account Settings Read) | `Banner variant="secondary"` | Title "Can't check the audit logs". Description "Add Account Settings Read to an account source to see who signs in with OAuth. It also shows who uses each API token." | `oauth-signins-unavailable` |
| Sign-ins: partly available | Some accounts are `no_permission` or `failing` | The table, then the note | "The audit logs of {accounts} aren't read because their sources don't have Account Settings Read." | `oauth-signins-partial` |
| Recent changes dialog | "View changes" on a row, or `?changes={userId}` | The dialog over the page | Title "Recent changes · alex.morgan@example.com". Description "The 5 newest of 37 changes in the last 7 days." | `default&changes=88847ec484b0662011529ab8092c614c` |
| Recent changes, unknown ID | `?changes=` names nobody listed, or someone without recent changes | The page, with the dialog closed | — | `default&changes=x` |
| Large data | 40 people, long emails and client names, 10 changes each | 10 rows, then "Show all 40 people". Long values wrap inside their columns, and the table doesn't scroll sideways at 1280px | — | `large` |
| Managed OAuth: listed | Apps with managed OAuth, some with a finding | The table (decision 61) | As above | `default` |
| Managed OAuth: none | Every readable account has no app with managed OAuth | `Empty size="sm"` | "No Access application uses managed OAuth" | `oauth-apps-none` |
| Managed OAuth: unavailable | No account source can read Access applications | `Banner variant="secondary"` | Title "Can't check managed OAuth". Description "Add Access: Apps and Policies Read or Zero Trust Read to an account source to check the managed OAuth settings of its Access applications." | `oauth-apps-unreadable` |
| Managed OAuth: partly available | Some account sources can't read Access applications | The table, then a note | "Access applications in {accounts} aren't checked because their sources don't have Access: Apps and Policies Read or Zero Trust Read." | `oauth-apps-partial` |
| Managed OAuth: not checked yet | No full scan has read Access applications yet | Text | "Managed OAuth settings appear after the next scan of all credentials. Select Scan now to check them now." | `empty` |
| Viewer | `role=viewer` | Same as admin: the page changes nothing | — | `default&role=viewer` |

#### Interactions

- **Scan now:** a full scan (same toasts as 5.1); the page refetches when it finishes.
- **View changes:** opens the recent changes dialog and adds `?changes={userId}`, so the dialog survives a reload, like
  `?run=` on Sources. Closing removes the parameter and returns focus to the button.
- `/oauth#managed-oauth` (from the Access service tokens notice, 5.13, and the Overview's OAuth users card) scrolls the
  managed OAuth section into view once the data loads; the scroll leaves room for the sticky mobile header.

#### Copy

| Element | Text |
| --- | --- |
| Title | OAuth |
| Description | Who signs in to the Cloudflare API with OAuth, and Access applications that issue OAuth tokens to CLIs and AI agents. OAuth sign-ins don't have expiry dates the monitor can read, so they aren't credentials and don't send alerts. |
| Sign-ins heading | Cloudflare API sign-ins |
| Sign-ins text | People who used an OAuth sign-in in the monitored accounts in the last 7 days, such as `npx cf auth login`, `wrangler login`, or an MCP server, from the accounts' audit logs. Cloudflare doesn't list OAuth authorizations or when they end; each person can see and revoke theirs in Manage OAuth authorizations on their profile. |
| Sign-ins columns | Person · Clients · Accounts · IP addresses · Requests |
| Sign-ins list labels (below 1280px) | Clients · Account / Accounts · IP address / IP addresses · Requests |
| Last seen | Last seen {relative time} |
| Requests | {n} requests · {n} changes · {n} failed (in the table, each part is on its own line) |
| Unknown person | Unknown user |
| View changes | View changes (sr-only " by {email}" / " by unknown user {first 8 characters of the ID}") |
| Copy user ID | Copy user ID {short ID} |
| Recent changes dialog title | Recent changes · {email} / Recent changes · Unknown user |
| Recent changes dialog description | The {shown} newest of {total} changes in the last 7 days. / {n} changes in the last 7 days. / 1 change in the last 7 days. |
| Show all | Show all {n} people |
| Managed OAuth heading | Access applications with managed OAuth |
| Managed OAuth text | Managed OAuth lets CLIs and AI agents sign in to an Access application as a person. Each sign-in gets a short-lived access token and a refresh token that keeps it signed in until the grant session ends, and anyone who copies that refresh token can use the app until then. Cloudflare doesn't list these sign-ins, so this checks each application's settings against Cloudflare's recommendation: access tokens of 5 to 15 minutes, grant sessions of 1 to 2 weeks. |
| Managed OAuth columns | Application · Grant session · Access token · Allowed clients · What to do |
| Managed OAuth list labels (below 1280px) | Grant session duration · Access token lifetime · Allowed clients |
| Managed OAuth allowed clients | Any localhost client · Any loopback (127.0.0.1) client · {each allowed redirect URI} · Dynamic registration off · Dynamic registration on, no redirect URIs allowed · Device sign-in (device authorization grant) on |
| Managed OAuth app types | Self-hosted application · MCP server · MCP server portal · End user application · {type as stored} |

## 6. Flows

### 6.1 Act on an alert (top task 1)

1. A digest email arrives: "Cloudflare credentials: 1 expiring". The owner selects **View in dashboard** for their credential.
2. Access authenticates them through NIST Okta (instant if they already have a session), and Credential detail opens.
3. The Expiring banner says what happens and by when. "How to renew" gives the type-specific steps.
4. They select **Open in Cloudflare**. The right dashboard page opens in a new tab, and they renew the credential there.
5. Feedback: the next scan (within 6 h), or **Scan now** on Credentials, picks up the new expiry. The credential leaves Needs action, the old alert cycle closes, and no more alerts are sent for the old expiry.
6. Failure path: if the link opens the wrong page, the "How to renew" steps still name the dashboard path.

### 6.2 Weekly review (top task 2)

1. An admin opens `/`. **Needs action** is selected and sorted by urgency.
2. They scan the Status and Expires columns. "Last used" shows which tokens are idle and can be deleted instead of renewed.
3. For each row: open it in Cloudflare and renew, or open detail and mute it with a reason.
4. They switch to **No expiry** to review hygiene exceptions.
5. Feedback: tab counts update after each mute. The sidebar badge goes down.

### 6.3 Check that the data can be trusted (task 3)

1. The freshness line on Credentials shows "Last scanned 2 hours ago". A partial or stale banner appears when relevant.
2. Selecting **View sources** shows each source's result, the error with a fix hint, scanning-token expiry, user coverage, and recent scans.
3. **View errors** on a scan run opens the per-error table.
4. After fixing the token (for example adding a permission and running `wrangler secret put`), they select **Scan now**. The source shows "OK" and the banner disappears.

### 6.4 Mute a credential (task 4)

1. On Credential detail an admin selects **Mute**, and the dialog opens.
2. They choose a reason, add a note if needed, choose "Mute until" (default "It's renewed or deleted"), and select **Mute alerts**.
3. Success: the dialog closes, the toast "Alerts muted for {name}." appears, and the Muted badge and banner show. The credential moves from Needs action to Muted.
4. Failure: an inline error inside the dialog, with the values kept.
5. To unmute: select **Unmute** on detail. It happens immediately with a toast.
6. Muting ends automatically when `expiresAt` changes or the date passes. That event is recorded in the audit log.

### 6.5 Add a channel and test it (task 5)

1. On Notifications an admin selects **Add channel**.
2. They choose Email or Webhook and fill in the name, recipients, or URL (plus optional authentication).
3. They select **Send test**. The result appears inline.
4. They select **Save channel**. The toast "{name} saved." appears and the row shows "On".
5. Failure: field errors appear inline. A save error appears in the banner at the top of the dialog.

### 6.6 Investigate a failed delivery and retry (task 6)

1. The Alert history count in the sidebar shows "2" (in its tooltip when the sidebar is collapsed). The admin opens Alert history, where a banner explains the failures.
2. They choose Status: **Failed** and read the error under the channel (for example "HTTP 401 Unauthorized").
3. **View notification channels** → edit the channel → **Replace** the header value → **Send test** shows success → **Save changes**.
4. Back on Alert history they select **Retry failed deliveries**. A toast shows the results. The rows update to "Sent", and the badge clears.

### 6.7 Scan now

1. Anyone selects **Scan now** on Credentials or Sources.
2. The button shows "Scanning…" and the freshness line shows "Scan in progress". This usually takes about 5–15 seconds.
3. When it finishes, a toast summarizes the result and the data refetches. If another scan is already running, an info toast appears and the page polls until that scan finishes.
4. If the user leaves the page, the scan gets up to 30 more seconds through `waitUntil`. If it still doesn't finish, its heartbeat stops, it shows as Interrupted within 30 s, and Scan now works again. The next scheduled scan covers anything missed.

### 6.8 Add a source

**Account source (operator):**

1. Run `npm run setup` again and add the account, or Sources → **Add source** → Account → follow the steps (create the token, `wrangler secret put`, add it to `sources` in `deployment.json`, deploy; decision 62).
2. Back on Sources, select **Scan now**. The new source row shows its coverage and result.
3. Failure: the row shows "Secret missing" or "Failing" with a fix hint.

**Your own user API token (anyone, decision 56):**

1. Sources → **Add your user API token** (or "Add your token" in the coverage banner, the unknown tokens table, or the User API tokens page).
2. Follow the steps to create a read-only token in the Cloudflare dashboard, paste it, and select **Add token**.
3. If Cloudflare reports a problem (for example the token can't read your API tokens), the message under the field says what to change in the token's User policy. Editing a token keeps its value, so paste the same token again.
4. The dialog closes and a scan of user API tokens starts. Your row shows its result, and your tokens appear on the User API tokens page.
5. Later, if the token stops working, the row shows the fix hint; use **Replace token** with a new token, or edit the old one and select **Scan now**.

## 7. Feedback patterns

| Situation | Pattern |
| --- | --- |
| Action succeeded | `Toasty` toast, `success` variant, closes on its own after 5 s. Examples: "Alerts muted for {name}." "{name} saved." "Thresholds saved. They apply from the next scan." |
| Action failed | Inside a dialog: inline `Banner variant="error" size="sm"`, with values kept. On a page: `error` toast with a "Try again" action. |
| Page-level condition (stale, partial, failed scan, alerts off, failing channel) | `Banner` at the top of the content, in this order: scan failed, no successful scan yet, or partial (only one can apply at a time), then stale, then alerts off. So at most 3 apply and none is dropped. The 5,000-row cap is a note in the pagination row, not a banner. A session-expired banner replaces all of them. |
| Field validation | Inline under the field (`error` prop), on blur and on submit. Submit buttons stay enabled. |
| Long-running job (scan) | Button `loading` + freshness line "Scan in progress" + `aria-live` announcement. Polls `/api/status` every 5 s until the run finishes or is Interrupted (heartbeat more than 30 s old). A summary toast when it ends. The user can leave the page; the next scheduled scan covers anything missed. |
| Copy to clipboard | Built-in feedback in `InlineCopyText` and `ClipboardText` |
| Destructive action | `LayerDialog.Alert` with a destructive action. No typing needed (5.9.2). |
| Background change seen on refetch (another admin muted something) | Data updates silently on focus refetch. No toast. |

## 8. Visual system

- **Components:** `@cloudflare/kumo` first. Blocks used: `ResourceListPage` (all 4 list screens). `PageHeader` is not used (see 5.2). `DeleteResource` is not used (see 5.9.2). `SkeletonLine` is imported from `@cloudflare/kumo` (it's exported from the loader module even though `kumo ls` doesn't list it). Every control that navigates is a `LinkButton` (Kumo `Button` always renders a `<button>`), and `LinkProvider` connects Kumo links to React Router.
- **Rules:** all `kumo-design` skill rules apply: 14px content text, sentence case, no `font-bold`, no `tracking-*`, no color transitions on hover, `ring` instead of border plus shadow, concentric radii, no nested `LayerCard`, and dialogs controlled by `open` (never conditionally rendered).
- **Color:** semantic Kumo tokens only (`bg-kumo-*`, `text-kumo-*`, `ring-kumo-line`). No raw Tailwind palette classes and no hex values.
- **Light/dark:** `data-mode="light|dark"` on `<html>`. The account menu's Theme choice (System, Light, Dark) is saved in `localStorage`; System, the default, follows `prefers-color-scheme` and updates live when it changes. `?theme=` overrides it in dev and preview (decision 36).
- **Status semantics:** every status is a `Badge` with an icon **and** a text label. Color is never the only signal.

**Credential status**

| Status | Badge variant | Icon (Phosphor) | Label |
| --- | --- | --- | --- |
| Needs attention | `error` | `WarningOctagonIcon` | Needs attention |
| Expired | `error` | `XCircleIcon` | Expired |
| Expiring | `warning` | `HourglassMediumIcon` | Expiring |
| Renewing | `info` | `ArrowsClockwiseIcon` | Renewing |
| OK | `success` | `CheckCircleIcon` | OK |
| No expiry | `warning` | `InfinityIcon` | No expiry |
| Disabled | `neutral` | `ProhibitIcon` | Disabled |
| Removed (detail only) | `neutral` | `TrashIcon` | Removed |

**Credential flags**

| Flag | Badge variant | Icon (Phosphor) | Label |
| --- | --- | --- | --- |
| Muted | `secondary` | `BellSlashIcon` | Muted |
| Not refreshed | `outline` | `ClockCounterClockwiseIcon` | Not refreshed |
| Scanner token | `outline` | `ScanIcon` | Scanner token |

**Alert status**

| Status | Badge variant | Icon (Phosphor) | Label |
| --- | --- | --- | --- |
| Sent | `success` | `CheckCircleIcon` | Sent |
| Partly failed | `warning` | `WarningCircleIcon` | Partly failed |
| Failed | `error` | `XCircleIcon` | Failed |
| Pending | `neutral` | `ClockIcon` | Pending |
| Skipped | `neutral` | `MinusCircleIcon` | Skipped |

**Scan run result**

| Result | Badge variant | Icon (Phosphor) | Label |
| --- | --- | --- | --- |
| Succeeded | `success` | `CheckCircleIcon` | Succeeded |
| Partial | `warning` | `WarningCircleIcon` | Completed with errors |
| Failed | `error` | `XCircleIcon` | Failed |
| Running | `info` | `Loader` (Kumo) | Running |
| Interrupted | `neutral` | `MinusCircleIcon` | Interrupted |

**Source status**

| Status | Badge variant | Icon (Phosphor) | Label |
| --- | --- | --- | --- |
| OK | `success` | `CheckCircleIcon` | OK |
| Partly failing | `warning` | `WarningCircleIcon` | Partly failing |
| Failing | `error` | `XCircleIcon` | Failing |
| Secret missing | `error` | `WarningOctagonIcon` | Secret missing |
| Not scanned yet | `neutral` | `ClockIcon` | Not scanned yet |

**Channel status**

| Status | Badge variant | Icon (Phosphor) | Label |
| --- | --- | --- | --- |
| On | `success`, `appearance="dot"` | (dot) | On |
| Off | `neutral`, `appearance="dot"` | (dot) | Off |

- **Time-left emphasis:** in the Expires column, a value of 7 days or less (and anything expired) uses `text-kumo-danger` with `WarningCircleIcon` before it. Everything else uses default text. The badge carries the meaning; this is reinforcement only.
- **Icons:** `@phosphor-icons/react` (`*Icon` names, all checked to exist), sized to the text next to them (16px at 14px text). Multi-line items use `h-lh flex items-center`.
- **Density:** comfortable tables with two-line cells (about 52px rows). Headers use `Table.Header variant="compact"`. Why: rows hold a name plus an identifier and a relative plus an absolute date, which people need to scan quickly. The lists are short enough (about 300 rows, 50 per page) that density isn't the bottleneck.
- **Spacing:** page sections `gap-6`. Heading-to-content `gap-1.5`. Card padding `px-5 py-4`. Toolbar rows `gap-2`.

## 9. Responsive behavior

| Breakpoint | Layout changes |
| --- | --- |
| ≥1280px | Sidebar expanded (260px). Full tables with every column. Credential detail cards in 2 columns. Dialogs at their set widths. |
| 768–1279px | Sidebar collapsed to icons by default below 1024px and expanded from 1024px (either can be toggled, and the choice is remembered). When collapsed, nav counts move into the tooltips. Credentials table hides the Scope and Last used columns: Scope moves under the name, and the identifier moves into the name tooltip (5.1). Last used stays on detail. Alert history combines Credential and Alert into one cell. Detail cards in 2 columns from 1024px, 1 column below. |
| <768px | Sidebar becomes a sheet behind a top bar. Tabs become a `Select`. Every table becomes a divided card list in one `LayerCard`. Actions go full width. `LayerDialog` becomes a bottom sheet. Pagination becomes `controls="simple"`. |

## 10. Accessibility (WCAG 2.2 AA)

- A keyboard path exists for every top task:
  - Tab order: skip link → sidebar → page actions → tabs → search → filters → table rows (name links, then open icon) → pagination.
  - The `/` key focuses search.
- Visible focus rings (Kumo default `ring-kumo-focus`) on every interactive element, including whole-row cards on mobile.
- Dialogs trap focus, close on `Esc`, and return focus to the button that opened them. `LayerDialog` (Base UI) handles this. Dialogs opened from a URL have no trigger, so Kumo's default applies.
- `aria-live="polite"` on the freshness line (scan progress and result), toasts (Kumo), test results in the channel dialog, and the filtered count ("Showing 1–9 of 9").
- Nav counts are part of each menu button's accessible name (3.1), not an `aria-label` on a span.
- Tabs announce counts, for example "Needs action, 9 credentials".
- Sortable column headers: the button sits inside the `th`, the active column has `aria-sort="ascending|descending"`, and the button label reads "Sort by Expires".
- Status is never shown by color alone: every badge has text. Delivery icons have screen-reader text. Coverage icons say "OK" or "Failed".
- External links (Open in Cloudflare, docs, leak report) say "(opens in a new tab)" in their accessible name.
- Tables use `th scope="col"`. Mobile card lists use `ul`/`li` with one link per item.
- Contrast is at least 4.5:1 in both modes. A UI review checks the `warning` and `info` badges on `bg-kumo-overlay`.
- `prefers-reduced-motion`: no skeleton shimmer (static `SkeletonLine`) and no dialog slide-in.
- Target size is at least 24×24 px. Icon buttons use `size="sm"` (28px) or larger.
- The UI never relies on hover alone. Tooltips also open on focus. Anything important in a tooltip is also on the detail page.

## 11. Performance budgets

| Metric | Budget |
| --- | --- |
| LCP (cold, desktop) | < 1.5 s |
| JS shipped (gzip) | Target, not a hard requirement (decision 29): < 300 KB for the landing route (265 KB in phase 2; about 270 KB for the Overview on 2026-12-11) and < 200 KB for the app shell (182 KB in phase 2; 224 KB on 2026-12-11, mostly Kumo's `DropdownMenu`, toast, and tooltip code for the account menu, decision 36: a candidate for lazy loading). The Overview chunk is 15 KB and the OAuth page's is about 5 KB (decision 63); the time range picker's content (calendar, date fields, range parser; decision 44) is 85 KB and loads only when the picker is used. Screens, fixture data, and dialogs are lazy-loaded. Fixtures are left out of production builds. |
| API p95 for the main view (`/api/credentials`, 2,000 rows) | < 300 ms. Response under 150 KB gzip. |
| Show a skeleton if waiting longer than | 150 ms |
| Client filter or sort of 5,000 rows | < 50 ms per keystroke (debounced search, memoized sort) |
| Manual scan (2 accounts, 28 zones) | Usually < 15 s. If it passes 60 s, the freshness line adds: "This is taking longer than usual." |

## 12. Security and privacy in the UI

- **Secrets never reach the browser.**
  - Scanning tokens are Worker secrets and are never returned.
  - User API tokens added on the Sources page (decision 56) go from the browser to the Worker once, over HTTPS, in a `POST` body. The Worker checks them with Cloudflare, then stores them in D1 encrypted with AES-GCM and `CHANNEL_SECRET_KEY`. They're never returned, logged, or written to `audit_log` (only the token ID and owner email are), and the dialog clears the value when it closes.
  - Webhook URLs, auth header values, and signing secrets are write-only. They're stored in D1 encrypted with AES-GCM using the Worker secret `CHANNEL_SECRET_KEY`. The API returns only `urlDisplay` (scheme + host + "/…"), `authHeaderName`, `hasAuthHeader`, and `hasSigningSecret`.
  - The Microsoft 365 client secret (decision 58) is write-only too: stored in the D1 `settings` row encrypted with `CHANNEL_SECRET_KEY`, bound (AES-GCM additional data) to that row and to the cloud, tenant, and client it was entered for, so an edited row can't send it to another tenant. It's returned only as `hasClientSecret`, never logged or written to `audit_log` (only "replaced" or "kept"), and the dialog clears it on close. The Worker keeps Microsoft's access token in memory only, keyed by a SHA-256 hash of the secret.
  - Cloudflare never returns service token client secrets, and the app doesn't ask for them.
- **What is shown on purpose:**
  - Token IDs, token prefix and last 4 characters (`cfat_…a1b2` or `cfut_…c3d4`, which Cloudflare documents as a way to identify a token), service token Client IDs, certificate hosts, and owner emails. These are identifiers, not secrets, and they help people find where a credential is used.
  - The Microsoft 365 tenant ID, client ID, and sender mailbox (decision 58) are shown to viewers too. They're identifiers, not secrets, and say where alerts come from.
  - Leak report URLs appear on the detail page only, never in emails or webhooks, so the location of a leaked secret isn't spread further.
- **Authentication:** Cloudflare Access sits in front of the whole Worker. On every `/api/*` request the Worker checks the `Cf-Access-Jwt-Assertion` header (or the `CF_Authorization` cookie) with `jose` against the team's signing keys: RS256 only, issuer `https://<team>.cloudflareaccess.com`, audience = the Access application AUD, 60 s clock tolerance, 5 s timeout on the key fetch (decision 50). If the token is missing or invalid, or the keys can't be fetched, it returns `401` (fail closed).
- **Authorization:**
  - Deny by default: one middleware requires an admin for every write (`POST`, `PUT`, `PATCH`, `DELETE`) except the allow-listed `POST /api/scans` (decision 50), `POST /api/sources/user-tokens`, and `DELETE /api/sources/usr_…` (dashboard source IDs only; decision 56). Admins are the emails in `ADMIN_EMAILS` and the D1 `admins` table; anyone else gets `403`.
  - The two source writes check ownership in the handler: a viewer can only add a token whose Cloudflare email matches their Access email (`422` otherwise) and only remove their own dashboard source (someone else's gets `404`, the same as a missing one; decision 59). Admins can add, replace, and remove anyone's. `SCAN_SOURCES` sources can't be removed from the dashboard (`409`).
  - For viewers, admin-only actions (buttons, menus, dialogs) are hidden, not disabled. Settings forms (thresholds and the source-failure switch) are shown disabled, so viewers can still read the values. The server is the real enforcement.
- **Mutations:** require `Content-Type: application/json` and a same-origin `Origin` header (CSRF protection on top of the Access cookie).
- **Audit trail:** every admin change (channel create, update, delete, or test; thresholds; mute, unmute, and automatic unmute; retry), every manual scan, every added, replaced, or removed user token (`source.add`, `source.replace`, `source.remove`, with the owner email and token ID, decision 56), every email delivery change and test (`settings.email.update` with the provider, cloud, IDs, and sender; `settings.email.test` with the result; decision 58), and every retired source (`source.retire` by `system`, decision 55) is written to `audit_log` with the actor's email and the time. The UI shows "Last changed by" for thresholds and channels. A full audit log screen is a non-goal.
- **Least privilege:** scanning tokens use read permissions only (5.8). User tokens added on the Sources page are rejected, and later fail, unless they hold only API Tokens Read and User Details Read on user resources (4.2). The dashboard can't change Cloudflare resources.
- **Caching:** every `/api/*` response sends `Cache-Control: no-store`.
- **Response headers (decision 51):** `Strict-Transport-Security: max-age=31536000; includeSubDomains` and `X-Content-Type-Options: nosniff` on everything. API responses get Hono's `secureHeaders()` (also `X-Frame-Options`, `Referrer-Policy: no-referrer`, and the cross-origin policies); static assets get `public/_headers` (also `X-Frame-Options: DENY` and `frame-ancestors 'none'`). No full Content Security Policy yet: `index.html` has an inline theme script that would need a hash.
- **Microsoft 365 hosts (decision 58):** the Worker only calls Microsoft's fixed sign-in and Graph hosts for the chosen cloud (`login.microsoftonline.com` or `.us`; `graph.microsoft.com`, `graph.microsoft.us`, or `dod-graph.microsoft.us`), with `redirect: "manual"` (a redirect would resend the form with the secret) and 10 s per call within 20 s per send. Admins enter a tenant ID (GUID or domain), not a URL, and the sender is a plain address (letters, numbers, `. _ + -`). The app should be limited to the sender mailbox with Exchange RBAC for Applications, not given tenant-wide Mail.Send (5.14).
- **Test limits:** tests send real messages to any address an admin types, and Microsoft 365 has no recipient allowlist for apps, so each admin gets 20 tests per 10 minutes, channel and email delivery tests together (`429 too_many_tests` with `Retry-After`, counted from `audit_log`). Email delivery tests only ever go to the admin's own email.
- **Webhook destinations (decision 52):** `https://` only, public hostnames only (no IP literals, single-label names, or internal suffixes such as `.local` and `.internal`), no credentials in the URL, `redirect: "manual"`, and a 10 s timeout. The rules are checked when a channel is saved or tested and again before every send. Workers can't reach private networks without a tunnel or VPC binding, so a DNS-resolution check isn't needed.
- **Logs (decision 53):** structured JSON in Workers Logs with a request ID (the Ray ID), the user (since decision 67 the Access user ID `user_id`, never the email), and the scan run. Every authentication failure (`authn_failed`), authorization denial (`authz_denied`), API request (`api_request`), and scan (`scan_finished`, `scan_failed`) is logged. Secret values are never logged; webhook URLs only as scheme and host. Since decision 59, `authz_denied` has the standard denial fields: `action`, `outcome`, `reason_code` (`missing_role`, `tenant_mismatch`, `policy_denied`), `detail`, `resource`, and `source_ip` (also on `authn_failed`), never the resource's contents; a test limit hit logs `rate_limited`. Since decision 60, every `audit_log` row also logs `audit_event` with the `action`, `actor`, and `target` (the detail stays in D1, because it can hold notes and addresses). Since decision 67, logs hold no email addresses: `actor` is `user` or `system`, an admin's address as a target is `email`, and a path segment with an address is `:email`; `audit_log` keeps the addresses.
- **Stored secrets (decision 59):** every secret the monitor stores has an owner (who added it, in `audit_log`) and a rotation schedule: dashboard user tokens must have an end date, and a new Microsoft 365 client secret needs its expiry date. Secrets that are no longer used are deleted: removing a user token deletes it, and "Remove Microsoft 365 settings" deletes the client secret. Every request to the Cloudflare API, which carries a token, uses `redirect: "manual"`.
- **Threat model:**
  - *Network paths:* only the custom domain `notifier.<domain>` behind Access. `workers.dev` and Preview URLs are off. The Cron Trigger has no network entry point.
  - *Data:* credential metadata (names, IDs, expiry dates, owner emails, usage IPs). No credential secrets are read or stored, except the channel secrets, the read-only user tokens added on the Sources page, and the Microsoft 365 client secret, which are encrypted. A copy of D1 without `CHANNEL_SECRET_KEY` holds only ciphertext. *Classification (decision 60):* **Restricted**, because D1 holds credentials (encrypted) and personal data (owner emails, the IPs that call each token); Cloudflare's data classification puts credentials, secrets, and customer personal data in that tier. D1 encrypts at rest, every connection is TLS, and the secrets are also encrypted in the application with AES-256-GCM.
  - *Blast radius:* a compromised admin can change alert settings, send test messages to public HTTPS hosts, add or remove user tokens, and point email delivery at another Microsoft 365 app (it only sends digests, which never contain secrets). With Microsoft 365, alert email comes from a trusted organization mailbox with no recipient allowlist, so a compromised admin could add outside recipients to a channel and send fixed-content digests and tests (20 tests per 10 minutes) that pass the organization's DMARC; the recommended Exchange mail flow rule (5.14 step 5) stops mail leaving the organization. Changing only the sender doesn't need the secret again; RBAC for Applications limits which mailboxes the app can use. Viewers can put text of their choice into digests through their own token names (HTML-escaped); a compromised viewer can read metadata, start scans, and add or remove their own user token. Every stored token is read-only, so neither can change Cloudflare resources.
  - *Dependency failures:* the Cloudflare API failing marks the source as failing and alerts after 2 scans; email (Email Service or Microsoft Graph) or webhook failures retry at each scan for 7 days; Access signing keys being unreachable means `401`; D1 being unavailable means `500`, and the scan is marked failed or interrupted.
  - *Kill switches (no deploy needed):* turn off channels on Notifications (stops alerts), remove the Cron Trigger in the dashboard (stops scheduled scans), or change the Access policy (blocks the dashboard). See RUNBOOK 7.4; RUNBOOK 7.5 rolls back a bad deploy and says when a rollback isn't enough (decision 60).

## 13. Platform architecture (what the UI depends on)

### 13.1 Stack

- One Cloudflare Worker with static assets, configured in `cloudflare.config.ts` from the per-deployment values in `deployment.json` (decision 62: `npm run setup`, `deploy`, and `teardown`) and built and deployed with the `cf` CLI and `@cloudflare/vite-plugin` 2 (Wrangler isn't used, except `npx wrangler secret put` for single secrets). SPA fallback: `assets.notFoundHandling = "single-page-application"`, and `assets.runWorkerFirst = ["/api/*"]` so API requests always reach the Worker, built with Vite + `@cloudflare/vite-plugin`. Two entry points: `fetch` (dashboard and API) and `scheduled` (the scan).
- React + TypeScript, Tailwind CSS v4, `@cloudflare/kumo`, `@phosphor-icons/react`. React Router in declarative mode (`BrowserRouter`; the app has no loaders or actions), connected to Kumo through `LinkProvider` (5.0). TanStack Query for fetching, focus refetch, and polling.
- API under `/api/*` in the same Worker (Hono), one sub-app per area in `worker/routes/` composed in `worker/routes.ts`. Authentication with Cloudflare Access, validating the `Cf-Access-Jwt-Assertion` header in the Worker with `jose` (decision 50). Workers Logs and traces are on; logs are structured JSON (decision 53).
- **Data and jobs**, each with the requirement it serves:

| Product | Used for | Requirement |
| --- | --- | --- |
| Cron Triggers | `0 */6 * * *`: scan every 6 hours | Credentials must be checked without anyone opening the dashboard. A 6-hour interval also gets the 15-minute CPU limit. Workflows aren't used: the scan takes seconds, and retries, de-duplication, and run history are handled in plain code and D1 (planning decision). |
| D1 | `credentials`, `scan_runs` (with `heartbeat_at`), `scan_errors`, `source_state` (latest result per source: status, failure streak, coverage per account and resource type, token, members), `alerts` (unique `dedupe_key` = subject + threshold key + `expires_at`), `alert_deliveries`, `channels` (encrypted fields), `settings`, `mutes`, `audit_log` (decision 30), `user_sources` (dashboard user tokens, encrypted, decision 56), `token_usage_hourly`, `token_usage_events`, `usage_sync` (decision 37), `token_actors` (token owners from the audit logs, decision 57), `oauth_activity_hourly`, `oauth_users`, `oauth_events` (OAuth sign-ins from the audit logs, decision 63) | History, de-duplication ("write the alert row before sending"), freshness, settings that admins edit, and user tokens people add without a deploy |
| Email Service (optional, decision 58) | `send_email` binding `EMAIL`, sender `ALERT_FROM` | Email channel. Workers Paid allows any recipient ([Send bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/)). A deployment can leave out the binding and `ALERT_FROM` and send through Microsoft 365 instead. |
| Microsoft Graph (not a Cloudflare product) | `POST /users/{sender}/sendMail` with an app-only token (client credentials), chosen and configured on Notifications (decision 58) | Email channel through the organization's own Microsoft 365 tenant, so its SPF, DKIM, DMARC, and retention apply, and no sending domain has to be onboarded to Email Service |
| Worker secrets | `SCAN_TOKEN_*` (scanning tokens), `CHANNEL_SECRET_KEY` | Read-only Cloudflare API access, and encryption of channel secrets and dashboard user tokens (decision 56). In production both are Worker secrets (encrypted, write-only, readable only by this Worker); `.dev.vars` holds separate values for local development only. Secrets Store isn't used (decision 47). Rotating `CHANNEL_SECRET_KEY` makes stored channel secrets and dashboard user tokens unreadable, so they have to be entered again. |
| Worker variables | `SCAN_SOURCES` (JSON: `[{id, kind, label?, accountId?, secret}]`), `ADMIN_EMAILS`, `DEFAULT_ALERT_RECIPIENT`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `APP_URL`, `ALERT_FROM` and `ALERT_FROM_NAME` (optional, decision 58), all built from `deployment.json` (decision 62) | Configuration that isn't secret |
| Cloudflare Access | Self-hosted application in front of the Worker's hostname, using the NIST Okta IdP | Authentication and identity for roles |

Not used: KV, R2, Queues, Workflows, Durable Objects, Secrets Store, Workers AI. No requirement needs them.

### 13.2 API contract

```ts
type ISO = string;
type Role = "admin" | "viewer";
type CredentialType = "account_token" | "user_token" | "service_token" | "certificate";
type CredentialStatus =
  | "attention" | "expired" | "expiring" | "renewing" | "ok" | "no_expiry" | "disabled" | "removed";
type Scope = { kind: "account" | "user"; id: string; label: string | null };
type ApiError = { error: { code: string; message: string } };

interface Me { email: string; role: Role }

interface ScanRunSummary {
  id: string; trigger: "cron" | "manual"; triggeredBy: string | null;
  startedAt: ISO; finishedAt: ISO | null;
  status: "running" | "succeeded" | "partial" | "failed" | "interrupted";
  credentialsFound: number | null; alertsSent: number | null; errorCount: number;
  scope: string | null;                // type page slug for a scoped scan; null = every credential (decision 45)
}
interface ScanRunDetail extends ScanRunSummary {
  errors: { sourceId: string; sourceLabel: string; scope: string; resource: string;
            httpStatus: number | null; message: string; hint: string;
            secretName: string | null }[];    // null for dashboard sources (decision 56)
  errorsTruncated: boolean;
}

interface StatusResponse {
  now: ISO;
  lastRun: ScanRunSummary | null;      // latest finished full scan (scoped scans left out, decision 45)
  running: ScanRunSummary | null;      // the scan in progress, of any scope
  pageRuns: Record<string, ScanRunSummary | null>; // per type page: latest finished scan that covered it
  lastSuccessfulAt: ISO | null;        // latest full scan that succeeded or partly succeeded
  typeCounts: Partial<Record<CredentialType, { total: number; needsAction: number }>>; // sidebar counts (decision 42)
  nextScheduledAt: ISO;
  stale: boolean;                      // now - lastSuccessfulAt > 13 h; false when lastSuccessfulAt is null
  failedSources: { id: string; label: string; error: string }[];
  sourcesConfigured: number;
  enabledChannels: number;
  failedAlerts: number;                // alerts with at least 1 failed delivery, less than 7 days old
  counts: { needsAction: number; noExpiry: number; muted: number; all: number }; // unfiltered
  scopes: Scope[];                     // for the Scope filter and the page description
}

interface CredentialRow {
  id: string; type: CredentialType; name: string | null; identifier: string | null;
  scope: Scope; zoneName: string | null;
  expiresAt: ISO | null; lastUsedAt: ISO | null; lastUsedApplicable: boolean;
  status: CredentialStatus; statusReason: string | null;
  muted: boolean; notRefreshed: boolean; lastSeenAt: ISO; isScannerToken: boolean;
  owner: string | null; cloudflareId: string;
  searchText: string;                  // lowercased: hosts, client ID, zone, owner
  cloudflareUrl: string;
}
interface CredentialsResponse { items: CredentialRow[]; truncated: boolean; generatedAt: ISO } // up to 5,000

type AlertKind = "threshold" | "expired" | "attention" | "source_failing";
type AlertStatus = "pending" | "sent" | "partial" | "failed" | "skipped";
interface Delivery {
  channelId: string; channelName: string; channelDeleted: boolean;
  status: "pending" | "sent" | "failed"; error: string | null; attemptedAt: ISO | null; attempts: number;
}
interface AlertSummary {
  id: string; createdAt: ISO; kind: AlertKind; thresholdDays: number | null;
  status: AlertStatus; skipReason: "superseded" | "renewed" | null;
  supersededBy: number | null; deliveries: Delivery[]; nextRetryAt: ISO | null;
  expiresAt?: ISO | null;              // the expiry the alert was created for; null: none (a never-issued certificate's "Never issued")
}
interface Mute {
  by: string; at: ISO; reason: "intentional" | "unused" | "planned" | "exception" | "other";
  note: string | null; until: ISO | null;            // null = until renewed or deleted
}
interface CredentialDetail extends CredentialRow {
  cloudflareState: string | null; createdAt: ISO | null; removedAt: ISO | null;
  removedReason: "not_found" | "source_removed" | null; // decision 55
  mute: Mute | null;
  effectiveThresholds: number[]; renewalWindowDays: number | null;
  nextAlert: { thresholdDays: number; at: ISO } | null;
  expiryAlertSentAt: ISO | null;
  notRefreshedReason: { sourceLabel: string; error: string; at: ISO } | null;
  token?: { prefix: string | null; suffix: string | null; permissions: string[];
            ipRanges: number; notBefore: ISO | null };
  serviceToken?: { clientId: string; duration: string; tags: Record<string, string>;
                   leak: { reportedAt: ISO; reporter: string; url: string | null } | null };
  certificate?: { hosts: string[]; validityDays: 14 | 30 | 90 | 365 | null;
                  certificateAuthority: "lets_encrypt" | "google" | "ssl_com" | null;
                  validationMethod: "txt" | "http" | "email" | null; packStatus: string;
                  validationErrors: string[];
                  certificates: { id: string; signature: string | null; expiresAt: ISO | null; status: string }[];
                  coveredBy?: CoveringCertificate };   // decision 64: only for a timed-out pack another certificate covers
  alerts: AlertSummary[];              // latest 20
  alertsTotal: number;
}

interface AlertRow extends AlertSummary {
  subject:
    | { kind: "credential"; id: string; name: string; type: CredentialType; scopeLabel: string | null; removed: boolean }
    | { kind: "source"; id: string; label: string };
  expiresAt: ISO | null;
}
interface AlertsResponse {
  items: AlertRow[]; total: number; page: number; perPage: 50;
  failedCount: number;                                        // same as StatusResponse.failedAlerts
  channels: { id: string; name: string; deleted: boolean }[]; // for the Channel filter
  credential: { id: string; name: string } | null;            // set when filtered by credential
}

interface Source {
  id: string; label: string; kind: "account" | "user";
  origin: "config" | "dashboard";      // SCAN_SOURCES, or a user token added on Sources (decision 56)
  secretName: string | null;           // null for dashboard sources
  added: { by: string; at: ISO } | null; // dashboard sources only
  status: "ok" | "partial" | "failing" | "missing_secret" | "never_scanned";
  consecutiveFailures: number; lastScannedAt: ISO | null;
  lastError: { message: string; httpStatus: number | null; hint: string } | null;
  token: { id: string; status: string; expiresAt: ISO | null; credentialId: string | null } | null;
  coverage: { accountId: string; accountName: string;
              resources: { type: "account_tokens" | "service_tokens" | "certificates" | "user_tokens";
                           ok: boolean; count: number | null; zonesOk?: number; zonesTotal?: number;
                           error: string | null }[] }[];
  userEmail: string | null;            // dashboard sources: known before their first scan
}
interface UnknownToken {               // decision 57
  tokenId: string; name: string | null; kind: "user" | "account" | "other";
  ownerEmail: string | null; ownerCovered: boolean;
  accounts: { id: string; name: string | null }[];
  requests: number; lastUsedAt: ISO;
  last: { ip: string | null; network: Network | null; client: string | null } | null;
}
interface SourcesResponse {
  sources: Source[];
  schedule: { cron: string; nextAt: ISO };
  userCoverage: { available: boolean; totalMembers: number; covered: string[];
                  uncovered: string[]; uncoveredTruncated: boolean;
                  unreadableAccounts: string[] };   // account labels whose source lacks Account Settings Read
  unknownTokens: { available: boolean; window: { start: ISO; end: ISO } | null;
                   items: UnknownToken[]; truncated: boolean };   // up to 200
  recentRuns: ScanRunSummary[];        // latest 20
}
interface CoveringCertificate {        // decision 64
  packId: string; packType: string;
  hosts: string[];                     // the covering host patterns, such as "*.example.com"
  expiresAt: ISO;                      // its first active certificate's expiry; coverage counts until then
  credentialId?: string | null;        // detail only: that pack's credential in this monitor
}
interface OAuthResponse {              // decision 63
  signIns: {
    checked: boolean;                  // false until a scan has tried any account's audit logs
    available: boolean;                // false until an account source's audit logs were read
    window: { start: ISO; end: ISO } | null;
    accounts: { id: string; name: string | null; state: "read" | "no_permission" | "failing" | "not_read"; error: string | null }[];
    people: OAuthPerson[];             // most recent first, up to 200
    truncated: boolean;
  };
  managedOAuth: { checked: boolean; available: boolean;           // decision 61 (on SourcesResponse until decision 63)
                  apps: ManagedOAuthApp[];                         // findings first, then by name
                  unreadableAccounts: string[] };                  // account names whose source lacks Zero Trust Read
}
interface OAuthPerson {
  userId: string; email: string | null;
  requests: number; changes: number; errors: number; lastSeenAt: ISO;
  clients: { client: string | null; requests: number; lastSeenAt: ISO }[];   // most used first
  accounts: { id: string; name: string | null }[];
  ips: { ip: string; network: Network | null; requests: number; lastSeenAt: ISO }[];   // newest first, up to 10
  recentChanges: { at: ISO; accountId: string; action: string | null; method: string | null; path: string | null;
                   status: number | null; client: string | null; ip: string | null }[];   // newest first, up to 10
}
interface ManagedOAuthApp {
  appId: string; name: string; type: string; domain: string | null;
  account: { id: string; name: string };
  grantDuration: string | null;         // Access's format, for example "730h"; null = Cloudflare's default
  accessTokenLifetime: string | null;   // for example "15m"; null = default (15 minutes)
  clientRegistration: { anyLocalhost: boolean; anyLoopback: boolean; allowedUris: string[] } | null;   // null = off
  deviceAuthorization: boolean;
  findings: ("long_grant" | "long_access_token")[];
  cloudflareUrl: string;                // Access applications in the dashboard
}
interface AddUserTokenInput { token: string; replaceId?: string }
interface AddUserTokenResponse { sourceId: string; email: string; replaced: boolean; expiresAt: ISO | null }

interface Channel {
  id: string; name: string; type: "email" | "webhook"; enabled: boolean;
  recipients?: string[];
  webhook?: { urlDisplay: string; authHeaderName: string | null; hasAuthHeader: boolean; hasSigningSecret: boolean };
  lastDelivery: { status: "sent" | "failed"; at: ISO; error: string | null; test: boolean } | null;
  updatedBy: string; updatedAt: ISO;
}
interface ChannelInput {               // secret fields: omitted = keep, null = remove
  name: string; type: "email" | "webhook"; enabled: boolean; recipients?: string[];
  webhook?: { url?: string; authHeaderName?: string | null; authHeaderValue?: string | null; signingSecret?: string | null };
}
interface TestResult { ok: boolean; message: string; httpStatus: number | null; at: ISO }

interface Settings {
  thresholds: { apiTokens: number[]; serviceTokens: number[]; certificates: number[] }; // allowed values: 90, 60, 30, 14, 7, 3, 1. The API always stores 1 in certificates (adds it if missing).
  sourceFailureAlerts: boolean;        // default true
  alertFrom: string | null;            // EmailDelivery.from: null when email can't be sent
  updatedBy: string | null; updatedAt: ISO | null;
}

type GraphCloud = "global" | "usgov" | "dod"; // Global or GCC · GCC High · DoD (decision 58)
interface EmailDelivery {
  provider: "cloudflare" | "microsoft365";
  cloudflareAvailable: boolean;        // the Worker has the EMAIL binding
  cloudflareFrom: string | null;       // ALERT_FROM
  microsoft365: { cloud: GraphCloud; tenantId: string; clientId: string; sender: string;
                  hasClientSecret: boolean; secretExpiresAt: string | null } | null; // YYYY-MM-DD, admin-entered
  from: string | null;                 // the sender in use; null when email can't be sent
  updatedBy: string | null; updatedAt: ISO | null;
}
interface EmailDeliveryInput {
  provider: "cloudflare" | "microsoft365";
  microsoft365?: { cloud: GraphCloud; tenantId: string; clientId: string; sender: string;
                   clientSecret?: string;          // omitted = keep the stored one (same tenant, app, and cloud only)
                   secretExpiresAt?: string | null };
}
```

| Endpoint | Method | Response shape (TS type) | Used by | Caching |
| --- | --- | --- | --- | --- |
| `/api/me` | GET | `Me` | Shell | `no-store` |
| `/api/status` | GET | `StatusResponse` | Shell badges, Credentials, Detail, Sources (polled every 5 s while a scan runs) | `no-store` |
| `/api/credentials` | GET | `CredentialsResponse` | Credentials | `no-store` |
| `/api/credentials/:id` | GET | `CredentialDetail` (404 → `ApiError`) | Credential detail | `no-store` |
| `/api/credentials/:id/mute` | POST (admin) | Body `{reason, note, until}` → `CredentialDetail` | Mute dialog | `no-store` |
| `/api/credentials/:id/mute` | DELETE (admin) | `CredentialDetail` | Detail (Unmute) | `no-store` |
| `/api/scans` | POST | Body `{}` (every credential) or `{ scope: "<type page slug>" }` (decision 45). `ScanRunSummary` when the scan finishes. `400 bad_scope` for an unknown slug. `409` → `ApiError` with `{running: ScanRunSummary}` | Scan now | `no-store` |
| `/api/scans/:id` | GET | `ScanRunDetail` | Scan errors dialog | `no-store` |
| `/api/sources` | GET | `SourcesResponse` | Sources, type page notices | `no-store` |
| `/api/oauth` | GET | `OAuthResponse` (decision 63) | OAuth, Access service tokens notice | `no-store` |
| `/api/sources/user-tokens` | POST (anyone, own token; admins any, decision 56) | Body `AddUserTokenInput` → `AddUserTokenResponse` (`201` added, `200` replaced). `422 validation` with `fields.token` for every rejected token (4.2), `409 already_covered` for a user in `SCAN_SOURCES`, `502 cloudflare_unavailable` when Cloudflare can't be reached | Add source dialog (5.8) | `no-store` |
| `/api/sources/:id` | DELETE (owner or admin) | `204`. `404` for an unknown source or, for a viewer, someone else's (decision 59), `409 config_source` for a `SCAN_SOURCES` source | Remove confirmation (5.4) | `no-store` |
| `/api/overview?from=&to=&offset=` | GET | `OverviewResponse` (`shared/api.ts`). `offset` = the browser's UTC offset in minutes, so chart buckets start on local hours and midnights. `400 bad_range` when `from ≥ to` or the range is over 365 days. | Overview | `no-store` |
| `/api/alerts?status=&channel=&credential=&q=&page=` | GET | `AlertsResponse` | Alert history | `no-store` |
| `/api/alerts/retry` | POST (admin) | `{ attempted: number; sent: number; failed: number }` | Alert history | `no-store` |
| `/api/channels` | GET | `Channel[]` | Notifications | `no-store` |
| `/api/channels` | POST (admin) | Body `ChannelInput` → `Channel` | Channel dialog | `no-store` |
| `/api/channels/:id` | PATCH (admin) | Body `Partial<ChannelInput>` → `Channel` | Channel dialog, turn on/off | `no-store` |
| `/api/channels/:id` | DELETE (admin) | `204` | Delete confirmation | `no-store` |
| `/api/channels/test` | POST (admin) | Body `ChannelInput & { id?: string }` → `TestResult`. `429 too_many_tests` (12) | Channel dialog | `no-store` |
| `/api/channels/:id/test` | POST (admin) | `TestResult`. `429 too_many_tests` (12) | Row menu "Send test" | `no-store` |
| `/api/settings` | GET | `Settings` | Notifications | `no-store` |
| `/api/settings` | PUT (admin) | Body `Pick<Settings, "thresholds" or "sourceFailureAlerts">` → `Settings` | Notifications | `no-store` |
| `/api/settings/email` | GET | `EmailDelivery` | Notifications (Email delivery, decision 58) | `no-store` |
| `/api/settings/email` | PUT (admin) | Body `EmailDeliveryInput` → `EmailDelivery`. Microsoft 365 is verified with a client-credentials token first: `422 validation` with `fields.cloud`, `tenantId`, `clientId`, or `clientSecret` when Microsoft rejects it (also for a missing secret, or `provider: "cloudflare"` without the binding or `ALERT_FROM`), `422 microsoft_signin_failed` for other sign-in errors (for example Conditional Access), `502 microsoft_unavailable` when Microsoft can't be reached or answers 5xx or 429, `500 missing_key`/`invalid_key` when `CHANNEL_SECRET_KEY` is missing or invalid (checked before anything goes to Microsoft) | Email delivery dialog (5.14) | `no-store` |
| `/api/settings/email/microsoft365` | DELETE (admin) | `EmailDelivery`. Deletes the Microsoft 365 settings and stored client secret (decision 59); email moves to Cloudflare when it can send, otherwise it stops. `404` when there are none | Remove confirmation (5.5) | `no-store` |
| `/api/settings/email/test` | POST (admin) | Body `{}` (saved setting) or `{draft: EmailDeliveryInput}` → `TestResult`. Sends to the admin's own email. Draft validation errors as for `PUT`, including Microsoft rejecting the cloud, tenant, app, or secret; sender problems and outages are in the `TestResult`. `429 too_many_tests` (12) | Email delivery card and dialog | `no-store` |
| `/api/admins` | GET | `AdminsResponse` (`admins`: `{email, source: "config" or "dashboard", addedBy, addedAt, lastSeenAt}[]`; `people`: `{email, role, lastSeenAt}[]`, newest first, up to 200) | Admins | `no-store` |
| `/api/admins` | POST (admin) | Body `{email}` → `AdminsResponse` | Add admin, Make admin | `no-store` |
| `/api/admins/:email` | DELETE (admin) | `AdminsResponse`. `409` for an `ADMIN_EMAILS` admin or yourself | Remove admin | `no-store` |

Errors: `400` (`bad_request`: a body that isn't valid JSON or isn't a JSON object, decision 60; `bad_scope`; `bad_range`),
`401` (no or invalid Access JWT), `403` (not an admin, or a write without a same-origin `Origin`), `404`
(including unknown `/api` routes, as JSON), `409` (scan already running), `415` (a write that isn't
`application/json`), `422` (validation, including a field of the wrong type,
`{error: {code: "validation", message, fields: Record<string, string>}}`),
`429` (`too_many_tests` with `Retry-After`, section 12), `5xx`. Every response, errors included, has the headers in section 12.

### 13.3 Fixtures and state switching

Every state can be built and screenshotted without a backend.

- **Switch:** in `vite dev`, and in preview builds with `VITE_FIXTURES=1`, the API client (`src/api/client.ts`) reads `?fixture=<name>` and returns that fixture's data for every endpoint, after a 300 ms delay, instead of calling `/api/*`. Production builds don't include fixture code: it's a dynamic import behind the environment flag.
- **Persistence:** the fixture name is kept in `sessionStorage`, so in-app navigation keeps it. `?fixture=` with no value clears it.
- **Special fixtures:** `loading` never resolves. `error` makes every endpoint return `500 {error: {code: "internal", message: "Internal error"}}`.
- **Clock:** fixtures set a fixed clock, `now = 2026-12-10T19:00:00Z` (2:00 PM EST), so relative times are identical in every screenshot.
- **Overrides:** `?role=admin|viewer` overrides `/api/me`. `?theme=light|dark` sets `data-mode`. `&fail=mutations`, combined with any fixture, makes every write return `500 {error: {code: "internal", message: "Internal error"}}` and every test endpoint return `{ok: false, message: "HTTP 401 Unauthorized", httpStatus: 401}`, so dialog and toast errors can be shown over normal data.
- **Named IDs:** scan runs `run_ok`, `run_partial`, and `run_big`. Channels `chn_email` and `chn_webhook`. Credentials: any ID resolves to the fixture's detail credential (`crd_default` is used in examples), except in `large`, which has `crd_large_token` and `crd_large_cert`.
- **Data rules:** fixtures use fake account IDs (`00000000000000000000000000000001` and so on), neutral names ("Acme - Production", "Acme - Staging"), and `@example.com` people (decision 27). Never real token IDs, customer names, or real people's emails.
- **Mutations:** in fixture mode they succeed after 500 ms and update in-memory fixture state. In the `error` fixture, and with `fail=mutations`, they fail.
- **User tokens (decision 56):** `POST /api/sources/user-tokens` picks its result from the pasted text, so every field error can be shown: `cfat_…` (account token), anything containing `noread` (no API Tokens Read), `nouser` (no User Details Read), `noexpiry` (no end date, decision 59), `write` (not read-only), or `bad` (Cloudflare rejects it). Any other value of 20+ characters adds a dashboard source for the signed-in user (or replaces theirs).
- **Email delivery (decision 58):** `PUT /api/settings/email` and `POST /api/settings/email/test` mirror the Worker and pick their result from the values entered. Tenant ID containing `bad` (tenant not found), `wrongcloud` (error under the cloud), `blocked` (Conditional Access banner), or `down` (`502` on Save, a failed test result on Send test). Client secret containing `bad` (rejected). Sender containing `noperm` (Send test only: 403 ErrorAccessDenied). Choosing Cloudflare without the binding (`notifications-no-email-binding`) or without `ALERT_FROM` (`notifications-no-sender`) is refused, and so is a new client secret without its expiry date (decision 59). `DELETE /api/settings/email/microsoft365` removes the Microsoft 365 settings. With `&fail=mutations`, tests fail with "HTTP 401 Unauthorized" (Cloudflare) or "Microsoft sign-in failed: invalid_client" (Microsoft 365). Anything else saves or sends.

| Fixture | Contents |
| --- | --- |
| `default` | 2 accounts (Acme - Production, 28 zones; Acme - Staging, 6 zones), 2 user sources (sam.lee@example.com's was added on the Sources page, decision 56), and 4 unknown tokens in the audit logs (3 user tokens, one whose owner is covered, and 1 account token; decision 57). 3 Access applications with managed OAuth (decision 61): Acme CLI gateway with a 730h grant session, Internal wiki with 1-hour access tokens, and Docs MCP server as recommended, with redirect URIs and device authorization. 3 people who used OAuth (decision 63): alex.morgan@example.com (cf CLI and Wrangler, both accounts, 5 recent changes, one failed), sam.lee@example.com (Wrangler, 3 changes), and an unknown user with `mcp-remote` and no changes. 230 credentials: the 214 tokens and edge certificates below, plus 16 certificates of the decision 41 and 64 types (3 edge certificates with no certificate yet: `www.status.acme.example` timed out and covered by `*.status.acme.example`, `beta.labs.acme.example` timed out and not covered, and `new.docs.acme.example` still being issued, "Not issued yet"; 2 custom hostname, one with validation timed out; 1 custom expiring in 11 days; 3 Origin CA; 1 Authenticated Origin Pulls; 2 client, one expiring in 23 days; 1 mTLS; 1 Access mTLS root CA; 2 Gateway, one inactive). Of the original 214: 1 Needs attention (leaked service token), 1 Expired (account token, expired 3 days ago), 7 Expiring (4 tokens, 2 service tokens, 1 certificate at 6 days), 14 No expiry, 3 Muted, 2 Disabled, 5 Renewing certificates, the rest OK. Needs action count 12. `/api/overview` is worked out from the same world (`src/api/fixtures/overview.ts`). 4 scanner tokens (one per source). Last run is the 18:00 UTC cron run, succeeded 1 h ago; next scheduled run 00:00 UTC (7:00 PM EST). 2 channels on (`chn_email`, `chn_webhook`), last deliveries sent. 20 alerts. Default thresholds. Detail route `crd_default`: account token `github-actions-deploy` (Acme - Production), expiring in 6 days, with 3 alerts. |
| `empty` | Sources configured (2) but no scan runs, no credentials, no channels, no alerts, and managed OAuth and OAuth sign-ins not checked yet |
| `empty-no-sources` | 0 sources, 0 runs, 0 credentials |
| `all-clear` | 120 credentials, 0 Needs action, 0 No expiry, 0 Muted. Next to expire: a certificate in 34 days. |
| `no-results` | `default` data with `?q=zzzz-no-match` applied on Credentials, and `?q=zzzz` on Alert history |
| `loading` | Every request stays pending |
| `error` | Every endpoint except `/api/me` returns 500, so each screen shows its own error state |
| `me-error` | `/api/me` returns 500 (the shell's "Couldn't verify your access" state) |
| `partial` | Latest run `run_partial` is `partial`: the NIST - Staging source is Partly failing (403 on Account API tokens, 2 scans in a row), so Staging's 9 account tokens are Not refreshed. Production is OK. 1 scan error. 1 source-failing alert. |
| `scan-failed` | Latest run `failed` (all sources 401). Last successful scan 7 h ago. Every row Not refreshed. |
| `stale` | Last successful scan 14 h ago (two scheduled runs missed). Otherwise `default`. |
| `scan-running` | `default` + `running` started 12 s ago. `POST /api/scans` returns 409. |
| `no-channels` | `default` with 0 channels on |
| `truncated` | 5,000 rows returned, `truncated: true` |
| `large` | 600 credentials across 12 accounts and 6 users, 8 managed OAuth apps with long names, domains, and redirect URIs (one account unreadable), 40 people using OAuth with long emails, client names, and paths (one account's audit logs unreadable), 120-character names, 50-host certificates, every status and flag. 2,000 alerts, 20 channels (one with 20 recipients), 15 sources, 500 members (480 uncovered), 20 runs (one with 250 errors), 60-character signed-in email, badge counts of 999+. Detail routes: `crd_large_token` (120-character name, 30 permission groups, 40 alerts) and `crd_large_cert` (120-character name, 50 hosts). |
| `viewer` | `default` with `role=viewer` |
| `alerts-failed` | `default` + 1 partly failed alert (email sent, Splunk HEC failed with HTTP 401) and 1 failed source alert (its only delivery, email, failed with `E_SENDER_NOT_VERIFIED`). `failedAlerts` = 2. Matches the 5.3 wireframe and flow 6.6. |
| `notifications-failing` | `default` with the webhook channel's last delivery failed (HTTP 401) |
| `notifications-partial` | Channels load, `GET /api/settings` returns 500 |
| `sources-missing-secret` | `default` + 1 source with `missing_secret` |
| `sources-no-members` | `default` with `userCoverage.available = false` |
| `sources-no-audit-logs` | `default` with `unknownTokens.available = false`, token usage unavailable on both account sources (decision 57), and OAuth sign-ins unavailable |
| `sources-all-monitored` | `default` with no unknown tokens |
| `sources-viewer-uncovered` | `default` signed in as the viewer jordan.kim@example.com, who has no user source but an unknown user token (decision 56) |
| `sources-token-failing` | `default` with sam.lee@example.com's dashboard token failing with a 403 on User API tokens, 2 scans in a row |
| `detail-user-token` | User token, owner shown, expiring in 12 days |
| `detail-service-token` | Service token, `8760h`, tags, expiring in 21 days |
| `detail-certificate` | 3-month certificate, 4 hosts, OK at 64 days, 2 certificates (ECDSA, RSA) |
| `detail-expired` | Account token expired 3 days ago, expiry alert sent |
| `detail-leaked` | Service token, disabled, leak reported by github 2 h ago with a report URL |
| `detail-cert-failing` | Certificate `validation_timed_out`, 1 validation error, 19 days left |
| `detail-renewing` | Certificate at 22 days, inside the renewal window, active |
| `detail-no-expiry` | Account token with no expiry, no alerts |
| `detail-cert-never-issued` | Edge certificate `validation_timed_out` with no certificate and nothing covering it (decision 64) |
| `detail-cert-covered` | Edge certificate `validation_timed_out` with no certificate, covered by `*.status.acme.example` (decision 64) |
| `oauth-apps-none` | `default` with no Access application using managed OAuth (decision 61; `sources-oauth-none` until decision 63) |
| `oauth-apps-unreadable` | `default` where no account source can read Access applications |
| `oauth-apps-partial` | `default` where Acme - Staging's source can't read Access applications |
| `oauth-signins-none` | `default` with no OAuth sign-ins in the window (decision 63) |
| `oauth-signins-unavailable` | `default` where no account source can read its audit logs |
| `oauth-signins-partial` | `default` where Acme - Staging's audit logs can't be read |
| `oauth-signins-one` | `default` with only alex.morgan@example.com using OAuth, like the lab (decision 68) |
| `detail-disabled` | User token, disabled |
| `detail-muted` | Account token `terraform-staging`, expired 3 days ago, muted by sam.lee@example.com ("unused", note "Replaced by terraform-staging-2."), expiry alert sent, 2 alerts (one partly failed). Matches the 5.2 wireframe. |
| `detail-removed` | Account token removed 5 days ago |
| `detail-source-removed` | Account token `ci-deploy-staging`, retired 2 days ago because its source was removed (decision 55) |
| `detail-not-found` | `GET /api/credentials/:id` returns 404 |
| `detail-not-refreshed` | Account token, its source's Account API tokens result failing, last seen 8 h ago |
| `empty-scanned` | 2 sources, 1 succeeded run, 0 credentials found |
| `never-succeeded` | 3 finished runs since Dec 9, 2026, all `failed` (401). No credentials. |
| `session-expired` | Every API call returns an opaque redirect, as Access does for an expired session |
| `notifications-no-sender` | `default` with `alertFrom: null` (Cloudflare Email Service without `ALERT_FROM`) |
| `notifications-m365` | `default` sending through Microsoft 365 (Global or GCC), client secret expiring in 20 days, last changed by alex.morgan@example.com (decision 58) |
| `notifications-no-email-binding` | `default` deployed without the `EMAIL` binding, Microsoft 365 not set up yet, so `alertFrom: null` |
| `notifications-email-error` | `default` with `GET /api/settings/email` returning 500 |
| `notifications-tests-limited` | `default` where every test (channel and email delivery) returns `429 too_many_tests` |
| `notifications-one-channel` | `default` with only `chn_email` on |
| `sources-partial-members` | `default` where only the Production source has Account Settings Read |
| `email-default`, `email-mixed`, `email-source-only` | Rendered digest samples (phase 2): `default`'s 9 alerts; credential and source alerts with 2 re-sent items; a single source-failing alert. Each with the matching webhook JSON. `npm run digests` writes `docs/ux/screenshots/<name>.html`, `.txt` (with the subject), and `-webhook.json`, and fails if a sample contains a leak report URL or token value. |

## 14. Implementation plan

Build in this order. Run a UI review at the end of each phase and fix Blocker and Major findings
before moving on.

1. **Scaffold:**
   - Vite + React + TypeScript + Tailwind v4 + Kumo set up correctly: `@source` for Kumo, Kumo styles imported before `tailwindcss`, and `isolate` on the app root.
   - `@cloudflare/vite-plugin`, Worker with `fetch` returning SPA assets.
   - App shell (5.0) with the Sidebar, `TooltipProvider`, `LinkProvider` with the React Router adapter, React Router routes (3.2), `data-mode` handling, the fixture client (13.3), `?role` and `?theme` overrides, and the fixed clock.
   - Add blocks: `npx @cloudflare/kumo add ResourceListPage`.
2. **Static screens:** every screen, dialog, and state in section 5, rendered from fixtures. No backend.
   - Shared helpers: time formatting (4.2), status Badge mapping (8), and the deep-link builder.
   - Email and webhook templates rendered from the `email-default`, `email-mixed`, and `email-source-only` fixtures as HTML and JSON files in `docs/ux/screenshots/` for review.
   - → UI review
3. **API:**
   - Hono routes return the 13.2 types from D1 (local D1 with seed data matching the `default` fixture). Fixtures stay available in dev.
   - Access JWT validation (with a dev bypass through `.dev.vars`), `ADMIN_EMAILS`, and error shapes.
   - → UI review
4. **Platform:**
   - `scheduled` scan (`runScan`), `fetchWithRetry` (429, 5xx, `Retry-After`), per-source isolation (`Promise.allSettled`), per-resource results and the heartbeat (4.2, 4.3), and alert claiming with the D1 unique key.
   - Digest delivery through the Email Service binding and `fetch`, plus channel secret encryption.
   - Cron `0 */6 * * *`, the Access application, and `SCAN_SOURCES` for NIST - Production and NIST - Staging.
   - Verify the deep links (open question 3), and confirm that the scanning token sees every account token (open question 10).
   - Local test: `npm run dev` (`cf dev`), then trigger the scheduled handler through Local Explorer: `POST http://localhost:5173/cdn-cgi/local/explorer/api/local/scheduled?worker=cf-token-expiration-notifier` with a `cron` value.
   - → UI review (final)

## 15. Acceptance checklist

- [ ] Every screen in section 5 matches its wireframe and component map.
- [ ] Every state in every screen's states table renders from its fixture.
- [ ] Screenshot matrix passes: each screen (credentials, credential detail, alert history, sources, notifications) × {`default`, `empty`, `error`, `large`} × {1440×900, 390×844} × {light, dark} (80 screenshots), plus each dialog (mute, scan errors, add source, channel, delete confirmation) × `default` × both widths × both themes (20 screenshots). Saved as `docs/ux/screenshots/<screen>-<fixture>-<width>-<theme>.png`.
- [ ] No `kumo-design` rule violations (code grep + visual check).
- [ ] No raw palette colors, hex values, `font-bold`, `tracking-*`, or z-index hacks for popups.
- [ ] All copy matches the section 5 copy tables, and headings are in sentence case.
- [ ] Top tasks in 1.3 can be done with the keyboard alone, within the target clicks and time.
- [ ] Long values truncate cleanly, with the full value available (tooltip, copy, or detail page).
- [ ] No console errors or failed network requests, except in the fixtures that fail on purpose: `error`, any fixture with `&fail=mutations`, `notifications-partial`, `detail-not-found` (404), and `session-expired`.
- [ ] No secret values reach the browser.
- [ ] The default route `/` shows **Needs action**, sorted Needs attention → Expired (most recent first) → Expiring (soonest first).
- [ ] Every status, flag, delivery result, and scan result shows an icon **and** a text label (section 8). Removing color doesn't remove meaning (grayscale screenshot check).
- [ ] Dashboard and alerts agree: in the `default` fixture, every credential with status Expiring has at least one effective threshold ≥ its days left, and no Renewing certificate has one.
- [ ] Network log check: no response from `/api/channels*` contains a full webhook URL path, a header value, or a signing secret. No response contains a full token value: nothing matches `cf(at|ut|k)_[A-Za-z0-9]{40}` or `cfast_[A-Za-z0-9]{40}`.
- [ ] With `?role=viewer`: no Add channel, row menu, Mute, Unmute, Save thresholds, or Retry button is in the DOM. Admin endpoints return `403` (phase 3+).
- [ ] The stale banner appears exactly when `lastSuccessfulAt` is more than 13 h old (`stale` shows it, `default` doesn't).
- [ ] Scan now: disabled while running. `409` shows the info toast. The freshness line announces through `aria-live`.
- [ ] Reloading any Credentials URL with filters, sort, and page restores the same view. Back from detail restores the list state.
- [ ] Every relative time has a tooltip with the absolute local time and UTC. Fixture screenshots use the fixed clock.
- [ ] Deep links open the correct Cloudflare dashboard page for one credential of each type (manual check in phase 4, results recorded in section 16).
- [ ] Alert emails and webhook payloads match 5.10 and contain no leak report URLs or secrets (rendered sample check in phase 2, live test in phase 4).
- [ ] Certificate thresholds: a 1-month certificate fixture (renewal window 7 days) shows Renewing at 5 days and Expiring only at 1 day or less with the default thresholds. With only 30 selected, a 2-week certificate still becomes Expiring at 1 day.
- [ ] Every error toast and dialog error renders with `&fail=mutations` over normal data.
- [ ] Sidebar counts: visible at 1024px and wider, in the tooltips when collapsed, and announced as part of each menu button's name.
- [ ] A manual scan abandoned by closing the tab shows as Interrupted within about 60 s, and Scan now works again (phase 4).
- [ ] OAuth (5.15, decision 68) at 1280×900 and 1440×900, light and dark, with `default`, `oauth-signins-one`, and `large`: the sign-ins and managed OAuth cards have the same left and right edges and the same first-column width (within 1px); every column header is one line; neither table scrolls sideways; `…/*` redirect URIs don't leave `*` alone on a line. At 390×844 both sections are divided lists in one card each. `default&changes=88847ec484b0662011529ab8092c614c` opens the recent changes dialog, Esc closes it and removes `?changes=`, and focus returns to that row's View changes button. Screenshots: `docs/ux/screenshots/phase3/oauth-<fixture>-<width>-<theme>.png`, plus `oauth-changes-dialog-<width>-<theme>.png`.

## 16. Open questions and decisions

| # | Question / decision | Options | Decision | Date |
| --- | --- | --- | --- | --- |
| 1 | Who can change settings? | Admins edit, others view / everyone edits / read-only | **Admins edit, others view.** `ADMIN_EMAILS` variable, plus admins added on the Admins page (decision 35). Anyone can run Scan now. | 2026-12-10 |
| 2 | How to cover user API tokens | Opt-in per user / scanning user only / leave out of v1 | **Opt-in per user**, with coverage shown on Sources (Account Settings Read needed for the member count) | 2026-12-10 |
| 3 | Exact deep links for account API tokens, Access service tokens, and certificates in the current dashboard | As listed in 4.2 | **Open.** Verify in phase 4 and update 4.2. | — |
| 4 | Alert grouping | One digest per scan / one message per credential | **One digest per scan per channel** | 2026-12-10 |
| 5 | Webhook formats | Generic JSON / Teams / Slack / Google Chat | **Generic JSON** with an optional auth header and HMAC signature | 2026-12-10 |
| 6 | Should custom (uploaded) certificates be monitored? They don't auto-renew, so they're the riskiest certificates if NIST has any. | Add in v1 / v1.1 / never | **Open.** Recommend v1.1 if a scan finds any. | — |
| 7 | Zone-scoped Access service tokens (legacy) | Scan with one extra call per zone / skip | **Assumed skip in v1.** Confirm that NIST has none. | 2026-12-10 |
| 8 | Sending domain for Email Service (for example `credential-alerts@<subdomain>.<customer domain>`). It needs SPF and DKIM records on a nist.gov zone. | — | **Open.** Who approves DNS changes on nist.gov? Not needed if NIST sends through its Microsoft 365 tenant (decision 58). | — |
| 9 | Splunk HEC payload: raw endpoint, or an `event` wrapper option? | Raw endpoint / add a "Splunk HEC" format | **Open.** Ask NIST's Splunk admins. Generic JSON + raw endpoint assumed. | — |
| 10 | Does an account-owned token with Account API Tokens Read list **all** account tokens, not only the ones it created? | — | **Yes, confirmed in the lab.** A CFAT listed 34 account tokens: 12 created by one user, 1 by another, 21 with no creator email, including itself. A CFAT gets `403 9109` on every `/user/*` endpoint, and none of the 435 account permission groups covers user tokens, so user tokens still need opt-in (decision 2). In phase 4, compare the count with the NIST dashboard. | 2026-12-10 |
| 11 | Routing | Every channel gets everything / per-channel filters | **Every channel gets everything** | 2026-12-10 |
| 12 | Thresholds | Editable per type / fixed | **Editable per type.** Defaults: tokens 30, 14, 7, 1. Certificates 14, 7, 1, applied only inside the renewal window. | 2026-12-10 |
| 13 | Muting | Mute with reason and end date / no muting | **Mute with reason and end date**, ends automatically on renewal | 2026-12-10 |
| 14 | Credentials with no expiry | Hygiene warning / neutral / hidden | **Hygiene warning** (own tab, warning badge, no alerts) | 2026-12-10 |
| 15 | Scheduler | Cron Trigger / Workflows | **Cron Trigger every 6 h.** Retries, de-duplication, and run history handled in code and D1. | 2026-12-10 |
| 16 | Scanning token storage | Worker secrets / Secrets Store | **Worker secrets.** Revisit if NIST wants central secret management. | 2026-12-10 |
| 17 | Accounts at launch (assumption 1) | Production + Staging / all 6 accounts the customer's admin can reach | **Assumed Production + Staging.** Add others by adding sources. | 2026-12-10 |
| 18 | Retention periods (scan runs 90 d, alerts 365 d, removed credentials 30 d, audit log 365 d) | — | **Assumed.** Confirm against NIST records policy. | 2026-12-10 |
| 19 | Audit log screen | v1 / later | **Later.** Data is stored from day one. | 2026-12-10 |
| 20 | Access application and IdP | NIST Okta via the team's `<team>.cloudflareaccess.com` / other | **Assumed NIST Okta** (existing dashboard SSO setup) | 2026-12-10 |
| 21 | Certificates whose thresholds all fall outside the renewal window | Always add 1 day / warn on save | **Always add 1 day** for certificates (from the spec review). Change if you prefer a warning. | 2026-12-10 |
| 22 | Does muting stop leak report alerts? | Yes / no | **No.** A leak is a new security event (from the spec review). | 2026-12-10 |
| 23 | Does Partly failing (some resources erroring) count toward "Source failing" alerts? | Yes / failing only | **Yes**, because a missing permission is a blind spot. Alerts are on by default (from the spec review). | 2026-12-10 |
| 25 | Deployment target | — | **Lab deployment** in the account behind `CLOUDFLARE_ACCOUNT_ID`, Worker `cf-token-expiration-notifier`, on a custom domain in the lab's zone. | 2026-12-10 |
| 26 | Alert email recipient and sender | — | **Recipient: the lab owner's address**, seeded as the default email channel (phase 3). The `send_email` binding allows only that destination (`allowed_destination_addresses`) and only the sender `credential-alerts@<lab domain>` (the lab's domain is already onboarded to Email Sending). Widen the allowlist to add more recipients. | 2026-12-10 |
| 27 | Fixture names in the deployed preview | NIST-like / neutral | **Neutral.** The lab preview was public until Access went in front (decision 28), and screenshots get shared, so fixtures use "Acme - Production", "Acme - Staging", and `@example.com` people instead of customer names or real people's emails. This replaces the "NIST-like names" rule in 13.3. | 2026-12-10 |
| 28 | Access in front of the lab deployment | Now / phase 4 | **Now.** Access app "Credential expiry monitor" on the lab hostname and team domain, 24 h sessions. Reusable policy "Credential expiry monitor - allowed users" allows the lab owner. Login methods: the lab's identity providers and one-time PIN (user's choice, no auto-redirect). `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and `ADMIN_EMAILS` are set in `cloudflare.config.ts`; the Worker validates the JWT from phase 3. SSO logins must present an allowed email; add other emails to the policy as needed. | 2026-12-10 |
| 24 | User tokens: can any token read another user's tokens? | — | **No, confirmed.** The API has only `/user/tokens` (the caller's own tokens), CFATs get `403 9109` on `/user/*`, and no account permission covers user tokens. Opt-in per user stays (decision 2). | 2026-12-10 |
| 29 | JS budget (section 11 said < 200 KB gzip initial), which can't be met with Kumo | Raise the budget to < 300 KB for the landing route and keep < 200 KB for the shell / swap libraries / drop Kumo | **Raise it; it's a target, not a hard requirement.** The 200 KB figure was a rule-of-thumb target written into this spec, not a NIST or user requirement. New targets: < 300 KB for the landing route and < 200 KB for the shell, to catch regressions. Measured on the phase 2 production build (no fixtures): the shell chunk is 182 KB, and the Credentials route adds 82 KB, so `/` loads 265 KB. About 132 KB of that is Kumo (Select, DropdownMenu, Checkbox, Tabs, Table, Pagination, Sidebar, Toasts), 65 KB is React DOM, 27 KB is Phosphor icons, 13 KB is app code, 12 KB is React Router, and 11 KB is TanStack Query. Other screens and dialogs load on demand. Replacing the router or query library saves at most about 20 KB. | 2026-12-10 |
| 30 | D1 tables as built | As listed in 13.1 / fold per-run results into source state | **Folded.** `scan_results` and `accounts` became `source_state` (the latest result per source, including coverage per account and resource type, which is all the UI shows) plus `scan_errors` per run. Not refreshed and removal are worked out at write time per (scope, resource type, zone) and stored on each credential. | 2026-12-10 |
| 31 | Local development without Access | Skip auth locally / simulate Access | **`DEV_ACCESS_EMAIL` in `.dev.vars`.** Honored only for `localhost` requests, and only declared in `cloudflare.config.ts` in development mode, so a deployed Worker never has it. | 2026-12-10 |
| 32 | Secrets in `cloudflare.config.ts` | Undeclared / `bindings.secret()` | **Declared** (`CHANNEL_SECRET_KEY` and the scanning token), so they're typed and `cf dev` loads them from `.dev.vars`. `cf deploy` requires them, so a new source's secret must exist before the deploy that adds it. The lab scanning token is a read-only account token created by the lab owner. | 2026-12-10 |
| 33 | Threshold alerts for Needs attention credentials | Only the attention alert / attention plus thresholds | **Both, unless turned off.** The alert rules (4.2) exclude only muted and turned-off credentials, so a certificate whose renewal is failing still gets its threshold and expiry alerts. A leaked service token that Cloudflare turned off gets only the attention alert, and its Next alert reads "None. Turned-off credentials don't alert." | 2026-12-10 |
| 34 | The lab zone's rate-limiting rules on `/api/*` | Exclude the host / leave | **Leave.** The rule allows 100 requests per minute per IP before a JS challenge; the dashboard makes about 4 calls per page and 12 per minute while a scan runs. | 2026-12-10 |
| 35 | Designating admins in the UI | `ADMIN_EMAILS` only / an Admins page | **Admins page** (5.11), requested by the project owner after phase 4. D1 `admins` holds dashboard-added admins; `ADMIN_EMAILS` stays the permanent list and can't be removed from the UI, and admins can't remove themselves, so nobody gets locked out. Sign-ins are recorded in D1 `users` (on `GET /api/me`) so admins can pick from people who've signed in. Access still decides who can sign in at all. | 2026-12-11 |
| 36 | Sign out and color theme | — | **Account menu in the sidebar footer** (3.1): Theme (System, Light, Dark; System is the default, saved per browser) and Sign out (`/cdn-cgi/access/logout`, which ends the Access session for this app). | 2026-12-11 |
| 37 | Show who uses each API token, from where, and how often | Token list only / audit logs | **Audit Logs v2.** Each scan reads new events with `actor_context=api_token` (oldest first, cursor pages, up to 25 pages of 1,000 per account) for every account source, in whole hours up to 10 minutes ago. It stores hourly counts per token, source IP, and client (parsed user agent) plus each token's 25 most recent requests (method, path, status, Ray ID, IP, user agent, action), kept 8 days. Account Settings Read covers Audit Logs v2, so no new permission is needed; without it, usage shows as unavailable. Source IPs are labeled Cloudflare Worker (`2a06:98c0:3600::103`, the Workers egress address seen in the lab), Cloudflare network (Cloudflare's published ranges: WARP, Gateway, other services), or External. Covers API tokens acting on scanned accounts (account tokens and user tokens); Access service token usage would need Access logs (not built). | 2026-12-11 |
| 38 | Credentials list columns | Fixed / chooser | **Column chooser** (gear in the table header, saved per browser), like the dashboard's Account API tokens list. Optional columns at 1280px and wider: Scope, Last used (now with the last request's source: "Cloudflare Worker" or the IP, plus "+{n} IPs"), Usage (7 days) (sparkline of 42 four-hour buckets plus a compact total, like the dashboard's WAF Events column), Permissions (first 2 + "+{n}"), Created, Modified, Created by. Defaults: Scope, Last used, Usage. Sortable by usage, created, and modified. | 2026-12-11 |
| 39 | Should Scan now be a primary button? | Primary / secondary | **Replaced by decision 43.** Was: **Secondary (unchanged).** Kumo reserves `primary` for the main action of a view, and Credentials' main action is opening a credential (5.1). Scans run every 6 hours on their own, so a blue Scan now would compete with the task and suggest the data is stale. Scan now is primary only where it's the only action (the "No scan has run yet" empty state). | 2026-12-11 |
| 40 | Phase 3–4 review decisions | — | **Applied.** (a) `Banner.Action` always uses `variant="secondary"`: the filled variant measured 2.1–3.8:1 on alert and error banners (Kumo issue to file). Below 768px, banner actions move under the text. (b) Skipped alerts say "Not sent" ("No channel was on" for failed alerts with no deliveries), and credential detail leaves skipped alerts out, so its count matches "View all alerts"; an expiry that supersedes thresholds reads "Superseded by the expiry alert". (c) A certificate with no issued certificate yet: banner "Cloudflare is issuing this certificate" ("Cloudflare status: {pack status}. No certificate has been issued yet. If it stays pending, check its validation records in Edge Certificates."), Expires "Not issued yet", Next alert "None until a certificate is issued." (d) Moving a webhook to another host requires the header value and signing secret again. (e) Writes need an exact same-origin `Origin` and `Content-Type: application/json`. (f) Heartbeats continue through retry waits and digest sends; deliveries left pending by an interrupted run retry; renewal skips old alerts that were never delivered, including failed ones. (g) Error hints follow 5.4 word for word. Not changed: scope tooltips in table cells stay hover-only, to avoid a tab stop per row (like relative times). | 2026-12-11 |
| 41 | Which other credentials should be monitored, and how are they organized? | Tokens and advanced certificates only / every Cloudflare credential with an expiry | **Every credential with an expiry**, grouped into type pages (5.13). New types: universal certificate packs (type `certificate`; `backup_issued` packs skipped), `custom_hostname_certificate` (renewal-window rules, like advanced packs), and uploaded or issued certificates with their own thresholds (`thresholds.uploadedCertificates`, default 30, 14, 7, 1): `custom_certificate`, `origin_certificate`, `aop_certificate` (zone-level and per-hostname), `client_certificate` (API Shield), `mtls_certificate` (account), `access_certificate` (Access mTLS root CA), `gateway_certificate`. Their Cloudflare state maps revoked, pending revocation, inactive, deactivated, and disabled to Disabled. The new resources are optional: a 403 hides them (Sources shows "add {permission} to see them", the type page shows a banner) and doesn't change the source status. Permissions: zone-level ones use SSL and Certificates Read (already required); account mTLS needs Account: SSL and Certificates Read; Access mTLS needs Access: Mutual TLS Certificates Read; Gateway needs Zero Trust Read. Removal for zone-level types only happens in zones that were read. | 2026-12-11 |
| 42 | Should there be a summary page? | No / Overview at `/` | **Overview at `/` (5.12).** The credential list moves to `/credentials`; `/` with list parameters redirects there. The sidebar is grouped (3.1). The time range picker follows the Cloudflare dashboard (presets from Analytics, typed durations, calendar, start and end, time zone) and only affects the Activity section. Charts stay hand-drawn SVG: no chart library, to keep the bundle small (decision 29) and avoid new dependencies. `GET /api/overview` returns the snapshot and the range activity in one call; `StatusResponse.typeCounts` feeds the sidebar counts. | 2026-12-11 |
| 43 | Scan now: primary or secondary? (replaces 39) | Primary / secondary | **Primary**, at the user's request. Scan now is the main action on Overview, Credentials, the type pages, and Sources. On Sources, Add source becomes secondary so there is only one primary button. | 2026-12-11 |
| 44 | Can the time range picker add packages? | Kumo only / add packages | **Add packages, for the picker only** (the user, 2026-12-11; charts stay hand-drawn SVG). `react-aria-components` for segmented Start and End date-time fields (the browser's `datetime-local` inputs looked different in every browser and didn't match Kumo), `@internationalized/date` for time zone math, and `chrono-node` (English) for typed ranges. Plus a Local/UTC switch. The popover content is lazy-loaded on hover, focus, or open, so the packages (85 KB gzip with the calendar) don't affect the shell or the Overview's first load. | 2026-12-11 |
| 45 | Should Scan now buttons scan the same thing everywhere? | One shared scan / scan per page | **Per page** (the user, 2026-12-11). Overview, All credentials, and Sources scan every credential and share one state; each credential type page scans only its own credentials (`POST /api/scans {"scope": slug}`, `scan_runs.scope`, migration 0004), and only its button shows "Scanning…". The server still runs one scan at a time (scans share alert delivery and source state); a button pressed while another scan runs explains which one. Scoped scans merge coverage and leave the failure streak, "Last scanned", and members to full scans. Details in 4.3 "Manual scans". | 2026-12-11 |
| 46 | Should Notifications grow with the new credential types? | Keep 4 groups / thresholds per type page / alerts on-off per type / route types to channels | **Thresholds per type page** (the user, 2026-12-11): 8 groups (`THRESHOLD_GROUPS`), shown as a table from 1280px and as checkbox groups below. Custom certificates are split from the Cloudflare-managed edge certificates, and Access mTLS root CAs from the other mTLS certificates, so root CAs can default to 90, 60, 30, 14, 7, 1 days. Per-type on/off and per-channel routing were not chosen. | 2026-12-11 |
| 47 | Should `CHANNEL_SECRET_KEY` and the scanning tokens move to Secrets Store? | Keep Worker secrets / move all / move the key only | **Keep Worker secrets** (the user, 2026-12-11). They're already encrypted in Cloudflare, write-only, and scoped to this one Worker; `.dev.vars` is only used by `cf dev` with separate values. Secrets Store (`bindings.secretsStoreSecret`) adds central management, roles, and audit logs, worth it if several Workers share a secret or NIST requires central secret management. | 2026-12-11 |
| 48 | How should the Overview's cards be laid out? | Rows of equal cards / bento grid | **Bento grid** (the user, 2026-12-11), to remove the empty space under shorter cards. Each section is one grid (12 columns from 1280px, 6 from 1024px, 2 below) with a 2-row hero for Need action, Next to expire running down the right side (up to 10 items), and API token requests spanning the Activity section's height. "Notifications sent" and its chart share a card, as do "API token requests", its chart, and the most used tokens. Layout in 5.12. | 2026-12-11 |
| 49 | How compact should the time range picker be? | Wide panel / mirror the Cloudflare dashboard | **Mirror the dashboard** (the user, 2026-12-11): about 496 × 516 px instead of 640 × 650. Borderless custom range bar with no permanent examples line, a calendar column sized to the calendar, the dashboard's 8 presets (adds Last 1 hour; drops 72 hours and 21 days), "2026-12-10 07:28" fields with a calendar icon, and the time zone switch on the Apply row. | 2026-12-11 |
| 50 | Engineering review: how are the Access JWT and admin rights checked? | Hand-written JWT check and per-handler admin checks / `jose` and middleware | **`jose` and middleware.** Cloudflare's engineering standards prefer `jose` to hand-written JWT parsing and signature checks, so `jose` (`createRemoteJWKSet` + `jwtVerify`: RS256 only, issuer, audience, 60 s tolerance, 5 s key fetch timeout) is the second exception to "no new packages" after decision 44. It runs only in the Worker, so the dashboard bundle doesn't change. Admin rights are one deny-by-default middleware: every write needs an admin unless it's on the allow list (only `POST /api/scans`, decision 1), instead of a check inside each handler. | 2026-12-11 |
| 51 | Engineering review: security headers | None / HSTS and basics / full CSP | **HSTS and basics.** `Strict-Transport-Security: max-age=31536000; includeSubDomains` and `nosniff` everywhere: Hono `secureHeaders()` on `/api/*`, `public/_headers` for static assets (plus `X-Frame-Options: DENY` and `frame-ancestors 'none'`). A full CSP waits until the inline theme script in `index.html` gets a hash (section 12). | 2026-12-11 |
| 52 | Engineering review: which webhook URLs are allowed? | Any https URL / public hosts only | **Public `https://` hosts only:** no IP literals, single-label names, internal suffixes (`.local`, `.internal`, `.lan`, `.corp`, `.home.arpa` and similar), or credentials in the URL. Checked on save and test (new inline messages in 5.9.1) and again before each send, so older channels are covered. Ports aren't restricted (Splunk HEC uses 8088). No production channel was affected. | 2026-12-11 |
| 53 | Engineering review: logging and tracing | Plain `console` strings / structured logs and traces | **Structured logs and traces.** `worker/log.ts` writes one JSON object per event (`level`, snake_case `event`, `request_id` from the Ray ID, `user`, `role`, `run_id`, error name, message, and stack). One `api_request` line per request with status and duration, plus `authn_failed`, `authz_denied`, `api_unhandled_error`, `scan_finished`, `scan_failed`, `scan_skipped`, `usage_sync_failed`, and `source_scan_crashed`. `observability.traces` is on. The D1 `audit_log` stays the record of admin changes. | 2026-12-11 |
| 54 | Engineering review: what isn't applied, and why | — | **Accepted deviations:** declarative `BrowserRouter` instead of `createBrowserRouter` (no loaders or actions, and the data router would add to a shell that's already over budget); `cloudflare.config.ts` and the `cf` CLI instead of `wrangler.jsonc`; manual allow-list validation instead of Zod (a follow-up, since it means a new package and rewriting every handler's field errors); no i18n (an internal tool); the dashboard doesn't use `exactOptionalPropertyTypes` or `noUncheckedIndexedAccess` yet (about 240 errors, mostly from optional Kumo props). **Not applicable to the lab deployment:** CI/CD, a secrets vault, error tracking, gradual deployments, a separate staging environment, SIEM Logpush, and a dedicated account. Revisit these if the monitor moves to a NIST or Cloudflare-managed account. | 2026-12-11 |
| 55 | What happens to a source's credentials when it's taken out of `SCAN_SOURCES`? | Leave them / delete them / retire them like removed credentials | **Retire them** (the user, 2026-12-11). Before, they kept their last scanned data, stayed in every list, and kept alerting. Now each full scan marks credentials whose source isn't configured as removed (`credentials.removed_reason = 'source_removed'`, migration 0005), deletes that source's `source_state` and the `usage_sync` rows of accounts no source scans, logs `source_retired`, and writes `source.retire` to `audit_log` as `system`. Scoped scans don't retire (decision 45). An empty or unreadable `SCAN_SOURCES` retires nothing, so a broken config can't hide everything. The detail page says "This credential isn't monitored anymore" instead of "no longer exists in Cloudflare" (5.2), and the credential is deleted after 30 days like any removed one. Adding the source back restores its credentials on the next scan. Alerts already created keep their normal delivery and retries, as for any removed credential. | 2026-12-11 |
| 56 | How do people add their own user API tokens? | Worker secret + `SCAN_SOURCES` + deploy (CLI) / paste the token in the dashboard | **Paste it in the dashboard** (the user, 2026-12-15): "We don't want to rely on the CF Secrets process to add new tokens… without having to use CLI tools." Cloudflare only lets a token's owner list their user tokens, and has no API for admins to list other members' (internal feature requests FR-26529, FR-25371, FR-26770; Salesforce FR-29141 filed for NIST under "Improve token management lifecycle", SHIP-11919), so each person still provides a token, but now on the Sources page. `POST /api/sources/user-tokens` checks the token with Cloudflare (active; User Details Read; API Tokens Read through the token's own details; nothing but those two permissions, on user resources only, rechecked at every scan) and stores it AES-GCM encrypted with `CHANNEL_SECRET_KEY`, bound to its row as additional data, in D1 `user_sources` (migration 0006), one row per Cloudflare user. Security review fixes before release: an allowlist instead of "every permission ends in Read" (a read-all token would expose Workers code, tunnel tokens, and logs if D1 and the key leaked), decision 55's empty-`SCAN_SOURCES` guard kept, removal during a scan handled, and the viewer `DELETE` allow-list rule limited to `usr_` IDs. Viewers can add only their own token (Cloudflare email = Access email); admins can add anyone's. The owner or an admin can replace or remove it (`DELETE /api/sources/:id`, credentials retired at once). Both writes join `POST /api/scans` on the viewer allow list, with ownership checked in the handlers. Every rejection says what to change in the token's User policy (Start with a User policy, API Tokens: Read, User Details: Read). Hints for failing user sources now give the same dashboard steps, and dashboard sources never mention Wrangler. Account sources stay in `SCAN_SOURCES`. Reusing `CHANNEL_SECRET_KEY` avoids a second secret that would need the CLI; rotating it means re-entering channel secrets and dashboard tokens. Up to 200 dashboard sources; scans read 6 sources at a time. Details in 4.2, 5.4, 5.8, 12, 13.2. | 2026-12-15 |
| 57 | Can the monitor find user tokens nobody has added? | No / flag tokens seen in the audit logs | **Flag them** (the user, 2026-12-15). Account Audit Logs v2 record every API call with `actor.type` ("user" or "account"), `actor.email` (the user token's owner), and `actor.token.{id,name}` (checked against the lab account on 2026-12-15). The usage sync now keeps the newest of these per token and account in D1 `token_actors` (8 days, migration 0006; the first sync per account rereads the 7-day window once, recorded in `usage_sync.actors_backfilled`, without moving `synced_through` backwards). `GET /api/sources` returns `unknownTokens`: tokens used in the window with no credential row and not a scanning token, with owner, accounts, requests, and last use. Sources lists them with what to do (ask the owner to add a token, add your own, or fix the account source), and the User API tokens page notice counts them. Names and expiry dates of unknown user tokens can't be read; it only shows that they exist and are used. Needs Account Settings Read on an account source. No alerts. Details in 4.2 and 5.4. | 2026-12-15 |
| 58 | How does email go out at NIST? | Cloudflare Email Service only / a code change to send through Microsoft 365 / an admin setting in the dashboard | **An admin setting** (the user, 2026-12-15): "the admin can make this change in the worker dashboard GUI instead of as a code change." nist.gov mail is Microsoft 365 (MX `nist-gov.mail.protection.outlook.com`, commercial or GCC) with DMARC `p=reject`, and Email Service has no onboarded nist.gov sending domain (decision 8) and isn't in FedRAMP scope. Notifications gets an Email delivery section and dialog (5.5, 5.14, `?email=1`). The D1 `settings` row `emailDelivery` holds the provider and the Microsoft 365 cloud (Global or GCC, GCC High, DoD), tenant ID, app (client) ID, sender mailbox, the client secret (encrypted with `CHANNEL_SECRET_KEY`, bound to the row), and an optional admin-entered secret expiry (warning from 30 days before). Saving gets a client-credentials token, so Microsoft's errors show under the field to fix (AADSTS codes) and Conditional Access blocks show as a banner. Send test (to the admin only) works with unsaved values and shows Exchange's 403 or 404 under the sender. Mail goes out through Graph `POST /users/{sender}/sendMail` (HTML body, `saveToSentItems: false`); 401 retries once with a new token. The setup steps use Exchange RBAC for Applications scoped to the sender mailbox, not the tenant-wide Mail.Send permission. The stored secret is reused only for the same tenant, app, and cloud. Switching back to Cloudflare keeps the Microsoft 365 settings. The `EMAIL` binding and `ALERT_FROM` become optional, so a NIST deployment can leave them out; before anyone saves, the provider is Cloudflare when the binding exists, otherwise Microsoft 365 (not set up). `Settings.alertFrom` is now the sender in use. Audited as `settings.email.update` and `settings.email.test` (draft tests record the cloud, tenant, client, and sender). Security review fixes before release: the secret's encryption context also names the cloud, tenant, and client; Microsoft calls don't follow redirects and share a 20 s budget per send (under the scan heartbeat); the stored row is validated on read; Microsoft 5xx and 429 are `502`; draft tests return Microsoft's field errors like Save; the sender is a plain address; switching to Cloudflare needs `ALERT_FROM`; the dialog forgets the secret on close; and, because Microsoft 365 has no recipient allowlist, every admin gets 20 tests per 10 minutes (channel tests too) and the setup steps recommend an Exchange mail flow rule that keeps the sender's mail inside the organization. Changing only the sender doesn't need the secret again (RBAC for Applications limits the mailboxes). | 2026-12-15 |
| 59 | Engineering review of decisions 56–58 | — | **Applied** (2026-12-16). The Cloudflare API client sets `redirect: "manual"` on requests that carry a token (Microsoft calls already did). Every stored secret has an owner and a rotation schedule: dashboard user tokens must have an end date, and a new Microsoft 365 client secret needs its expiry date (the owner is whoever added it, in `audit_log`). "Remove Microsoft 365 settings" on Notifications (`DELETE /api/settings/email/microsoft365`) deletes the client secret; email moves to Cloudflare when it can send. Authorization denials log `reason_code` (`missing_role`, `tenant_mismatch`, `policy_denied`), `outcome`, `resource`, and `source_ip`, and removing a user token puts the owner in the lookup, so someone else's source is a `404` like a missing one (was `403`). A test-limit hit logs `rate_limited`, and the `429` has `Retry-After`. **Accepted deviations:** user tokens, channel secrets, and the Microsoft 365 secret are stored in D1, not a dedicated secrets platform, because people add them at runtime without the CLI (decisions 56 and 58); compensating controls are AES-256-GCM with additional data, the key in a Worker secret apart from the data, write-only APIs, and no logging of values. The test limit uses `audit_log`, not the `RATE_LIMITER` binding, whose periods are 10 or 60 s, counted per location. Request bodies are still validated by hand (decision 54). No authorization tests or circuit breakers yet (no test setup; scans run every 6 hours with bounded retries). A deployment in FedRAMP scope needs FIPS 140-3 validated cryptography and a FedRAMP-approved secrets store; that's a platform choice, not a code change. | 2026-12-16 |
| 60 | Engineering review, third pass | — | **Applied** (2026-12-17). Every tsconfig adds `noPropertyAccessFromIndexSignature`; about 170 reads of index signatures (raw Cloudflare API objects, JWT claims, field error maps) now use `obj["key"]`, destructuring, or typed field maps. The `!` assertions left in `worker/scan/collect.ts`, `shared/`, the dashboard, and the fixtures are gone. `readJson()` returns a checked JSON object (anything else is `400 bad_request`) instead of casting the body to the handler's type, and channel bodies are checked field by field (a wrong type is a `422` under that field); before, `null`, `{"name": 5}`, or a string for `recipients` threw and returned `500`. `isRecord()` replaces the `as Record<string, unknown>` casts. `DELETE /api/admins/:email` no longer decodes the parameter Hono already decoded (an address with `%` was a `500`). Every `audit_log` row also logs `audit_event` (action, actor, target; the detail stays in D1), and the threshold and automatic-unmute audit rows are written in the same batch as the change. The data is classified **Restricted** (encrypted credentials, owner emails, caller IPs), not internal (section 12). RUNBOOK 7.5 rolls back a deploy with `cf workers deployments` and says when that isn't enough. **Not applied:** a tagged-logger package (it needs the `nodejs_als` flag, and `worker/log.ts` gives the same output), the `hc` RPC client (waits for Zod, follow-up 1), parsing Cloudflare API responses and D1 rows field by field (follow-up), and Playwright with axe-core (waits for a test setup, follow-up 4). Metrics, SLOs, criticality tiers, and broad-impact change controls don't apply to the lab. | 2026-12-17 |
| 61 | Should the monitor track OAuth tokens that Access issues through managed OAuth? | Track the tokens / check each app's settings / nothing | **Check each app's settings, on Sources, with no alerts** (the user, 2026-12-17). Managed OAuth access tokens last minutes, and the refresh token (grant) lasts for the app's grant session (Cloudflare recommends 1–2 weeks for CLI and agent clients; a lab application had 730h). The API can't list grants (only revoke them per app or user), and a user's active sessions are their Access sessions (the lab's 730h entries came from the organization's 730h session setting, on apps without managed OAuth), so there's nothing to track, and a grant ending only means signing in again. The risk is a long grant: a refresh token copied from someone's computer works until it ends. Full scans of account sources now read `GET /accounts/{id}/access/apps` and store each app with managed OAuth in the source state (no migration): grant session, access token lifetime, dynamic client registration, and device authorization. `GET /api/sources` returns `managedOAuth` with findings `long_grant` (over 14 days) and `long_access_token` (over 15 minutes) from `shared/oauth.ts`. Sources has a new section "Access applications with managed OAuth" (5.4), and the Access service tokens page shows a notice when an app has a finding (5.13). Optional like decision 41's resources: it uses Zero Trust Read (already used for Gateway certificates); a `403` shows "Can't check managed OAuth" and never changes the source status. Details in 4.2. UI review fixes: the table becomes cards below 1280px (its columns didn't fit from 768px, and the unknown tokens table had the same bug), cells align to the top, the link opens the app's own page in the current dashboard (`/one/access-controls/apps/edit/{id}`) and names the app for screen readers, the labels match Cloudflare's (Grant session duration, Access token lifetime), cards show the status first, the copy names the narrower Access: Apps and Policies Read permission, and the notice title fits an access-token finding. | 2026-12-17 |
| 62 | How is the monitor deployed to another account? | Edit `cloudflare.config.ts` and follow the RUNBOOK by hand / a guided setup script | **A guided setup script** (the user, 2026-12-17: make deploying to NIST as seamless as possible). Per-deployment values (account, compliance region, Worker name, hostname, D1, Access team domain and audience, admins, first alert address, email provider, sources) live in `deployment.json`, checked by `parseDeployment()` (`deployment.ts`); `cloudflare.config.ts` builds the same bindings from it, so `Env` and the lab's build output are unchanged. Until the file is complete, `cf` commands that don't build (`mode` undefined: sign-in, account lists) get placeholders without an `accountId`; builds, the dev server, and deploys fail with the list of problems. `npm run setup` (`scripts/setup.ts`, no new packages) asks the questions, then reuses or creates the Access application and Allow policy (recognized by name), the D1 database (by name), `CHANNEL_SECRET_KEY` (never regenerated once set), and scanning tokens; saves `deployment.json` after each step that creates something; applies migrations; deploys with a private temporary `--secrets-file`; and checks for the redirect to Access. A `cf` OAuth sign-in can't create API tokens (`9109`), so setup asks for each scanning token (checked with `tokens/verify`), reads it from an environment variable with `--yes`, or lets it be skipped (the source then fails until it's set). `npm run deploy` type-checks, applies migrations, and deploys (`scripts/deploy.ts`); setup, deploy, and `npm run teardown` set `CLOUDFLARE_ACCOUNT_ID` from `deployment.json` because the variable overrides the config. Teardown deletes only what setup created (`appId`, `policyId`, and `tokenId` are recorded only then) and treats anything already gone as done. Tested end to end in the lab (a test Worker and hostname, then torn down). RUNBOOK section 2. | 2026-12-17 |
| 63 | How should OAuth sign-ins (cf CLI, Wrangler, MCP servers) be tracked, and where does OAuth show? | Track from the audit logs / track and alert on new ones / don't; an OAuth page and an Overview card / an Overview card only / Sources only | **Track them from the audit logs, on a new OAuth page with an Overview card** (the user, 2026-12-17). Cloudflare has no API that lists OAuth authorizations or when they end (each person sees theirs on their profile), but Audit Logs v2 records every OAuth request (`actor.context = "oauth"`, the user's ID and usually email, IP, user agent). The usage sync reads `api_token` and `oauth` events in the same request and hours, and keeps OAuth activity for 8 days in `oauth_activity_hourly`, `oauth_users`, and `oauth_events` (migration 0007, with a one-time backfill). `GET /api/oauth` returns people merged by user ID with clients, accounts, IPs, request and change counts, and up to 10 recent changes, plus the managed OAuth summary, which moved off `GET /api/sources`. The OAuth page (5.15, route `/oauth`, sidebar under Activity) has the sign-ins and the managed OAuth section; Sources no longer shows managed OAuth. The Overview's Activity section has a "People using OAuth" card. No alerts: sign-ins have no expiry date the monitor can read. The Cloudflare MCP server's user agent is named. Tested against the lab: today's cf CLI setup and teardown and Cloudflare MCP server requests show up. UI review applied: 14px managed OAuth cards, percentage skeleton widths app-wide, focus after "Show all", `checked` and per-account `state`, shortened paths, person headings, and the "OAuth users" card copy. Then, at the user's request (the layout spread across the page): one card per person in a two-column grid from 1280px with one fact per row, and the managed OAuth table's columns as shares of the width with dot and slash breaks. | 2026-12-17 |
| 64 | Why do edge certificates that need action show "Not issued yet"? | Clearer text and a coverage check / clearer text only / leave it | **Clearer text and a coverage check** (the user, 2026-12-17). The lab's three were leftover single-hostname Total TLS orders whose HTTP validation timed out before anything was issued, so there's no expiry date; their hostnames are covered by wildcard Advanced certificates. Lists and the detail page now say "Not issued" with the reason ("Not issued yet" only while Cloudflare is issuing). Full scans store, for a timed-out pack, the active pack in the same zone that covers every hostname (`certificate.coveredBy`); while that certificate is valid the pack is OK ("Covered by {patterns}") with no alerts. The detail page has a "Covered by" row, its own banners, and "What to do" steps (by validation method; deleting a Total TLS certificate opts the hostname out for good); the attention alert for a never-issued pack says "Certificate never issued". Lists use the short reason "Covered by {patterns}", on mobile too, breaking after dots (Expires column 168px). Custom hostname certificates aren't checked for coverage, so their never-issued banner says visitors get no certificate until the owner fixes validation; the alert label for a never-issued certificate's attention alert is "Never issued". The lab's three are now OK. | 2026-12-17 |
| 65 | How does the full-scan button say that it scans everything? | "Scan now" everywhere / "Scan all now" where it scans every credential | **"Scan all now" on Overview and All credentials** (the user, 2026-12-17), so it reads differently from a type page's "Scan now", which scans only that page's types (decision 45). The first-scan empty state on All credentials and the stale banner's action (always a full scan) say "Scan all now" too. Sources and OAuth keep "Scan now" for now. `ScanNowButton` takes a `label`. | 2026-12-17 |
| 66 | An empty Needs action tab read as "no credentials" (the user, 2026-12-17: 8 Access service tokens, none needing action) | Keep "No credential is expired…" / say how many are monitored | **Say how many are monitored**: "8 Access service tokens are monitored, and none is expired, failing, or inside an alert threshold." with a "View all 8" button, on All credentials and every type page; muted ones are named ("Apart from {m} muted…"), and a page with nothing monitored shows the "No {noun} found" view. | 2026-12-17 |
| 67 | Engineering review of decisions 61–66 | — | **Applied** (2026-12-17). Logs hold no email addresses: the request logger tags `user_id` (the Access user ID from the token's `sub`) instead of `user`; `audit_event` logs `actor` as `user` or `system` and an address as target as `email`; a path segment with an address is logged as `:email`; `user_token_added` drops `owner`. `audit_log` keeps the addresses. The Audit Logs v2 response is parsed field by field (`parseAuditEvent()`), and the scripts read `cf` output through `cfList()`/`cfObject()` and small parsers instead of a cast. Every `cf` call has a timeout (2 minutes, 15 for a deploy or migration), retried with backoff and jitter. `tsconfig.deploy.json` compiles the setup, deploy, and teardown scripts and `deployment.ts` with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. `workerName` and `database.name` must match Cloudflare's naming rules. Setup removes its secrets file on Ctrl-C. Not applied: application-layer encryption of emails and IPs (follow-up 7) and i18n (deferred for an internal tool). | 2026-12-17 |
| 68 | The OAuth page's layout didn't match the rest of the app (the user, 2026-12-17: "review the layout of the /oauth page … aligned with other views") | Keep one card per person / one table like Sources' unknown tokens | **One table like Sources' unknown tokens**. Sign-ins become one full-width `LayerCard` with a `Table` from 1280px (Person 24% · Clients 24% · Accounts 16% · IP addresses 20% · Requests) and a divided list below it, replacing the per-person cards on a two-column grid (which left half the row empty with one person and ragged rows with several). Recent changes move from a `Collapsible` in each card to a dialog opened by a ghost "View changes" button (`?changes={userId}`), like "View errors" on Sources' Recent scans. Both tables share the 900px minimum, the 1280px breakpoint, and a 24% first column. Managed OAuth's table headers become "Grant session" and "Access token" so every header fits on one line (the list labels and fix text keep Cloudflare's full names); columns 24% · 14% · 13% · 22% · the rest. `Breakable` never leaves a final piece under 3 characters on its own line (`…/*`). New fixture `oauth-signins-one`; section 2 gets its missing OAuth row. | 2026-12-17 |
| 69 | How wide are section descriptions? (the user, 2026-12-17: "Shouldn't the text take up the full width?" about the OAuth sections) | Keep the `max-w-prose` cap (about 65 characters per line) / full width everywhere / a wider cap | **Full width everywhere** (the user). Section descriptions and the notes under tables span the content width, like the page description above them and the full-width tables below, on OAuth, Sources (user token coverage, unknown tokens), Admins, and Notifications (email delivery, thresholds). Two places keep the cap because they aren't section descriptions: the numbered renewal steps on the credential detail page and the paragraph inside the Add source dialog. | 2026-12-17 |
| 70 | How are changes checked before they reach `main`? | — | **CI in the original repository**, not part of this copy: code scanning on every push, an automated code review on merge requests, and merges that need a passing pipeline. A new home for the code should set up its own CI with the same checks. | 2026-12-17 |
| 71 | What stays out of the repository? | — | **Neutral examples only, no screenshots.** Wireframes and examples use neutral names (`example.com`, `.example`), and docs point to each deployment's own `deployment.json` for its values. Screenshots aren't kept (`docs/ux/screenshots/**/*.png` is git-ignored); the digest samples from `npm run digests` and the diagram PNGs stay. | 2026-12-17 |
