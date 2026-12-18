import { useState } from "react";
import { useSearchParams } from "react-router";
import {
  Banner,
  Button,
  Collapsible,
  Empty,
  InlineCopyText,
  LayerCard,
  Link,
  Meter,
  SkeletonLine,
  Table,
  Text,
} from "@cloudflare/kumo";
import {
  CheckCircleIcon,
  MinusCircleIcon,
  PlugsConnectedIcon,
  PlusIcon,
  ShieldCheckIcon,
  UserIcon,
  WarningIcon,
  WarningOctagonIcon,
  XCircleIcon,
} from "@phosphor-icons/react";
import { DAY_MS } from "../../shared/credentials.ts";
import { TYPE_PAGES } from "../../shared/labels.ts";
import { ResourceListPage } from "../components/kumo/resource-list/resource-list";
import { useIsAdmin, useMe, useSources, useStatus } from "../api/queries";
import type { Source, SourcesResponse, UnknownToken } from "../api/types";
import { ActionBanner } from "../components/ActionBanner";
import { ErrorBanner, SkeletonRows } from "../components/common";
import { FreshnessLine } from "../components/FreshnessLine";
import { PageBanners } from "../components/PageBanners";
import { RelativeTime } from "../components/RelativeTime";
import { ScanNowButton, useScanNow } from "../components/ScanNow";
import { CREDENTIAL_STATUS, CredentialStatusBadge, RunStatusBadge, SourceStatusBadge } from "../components/status";
import { formatAbsolute, formatDate, formatNumber, formatRunDuration, formatTime } from "../lib/format";
import { useDocumentTitle } from "../lib/use-document-title";
import { useFocusRevealed } from "../lib/focus";
import { useNow } from "../lib/use-now";
import { AddSourceDialog, RemoveSourceDialog, ScanErrorsDialog } from "./sources/dialogs";

const RESOURCE_LABEL: Record<Source["coverage"][number]["resources"][number]["type"], string> = {
  account_tokens: "Account API tokens",
  service_tokens: "Access service tokens",
  certificates: "Edge certificates",
  user_tokens: "User API tokens",
  custom_certificates: "Custom certificates",
  custom_hostnames: "Custom hostname certificates",
  origin_certificates: "Origin CA certificates",
  aop_certificates: "Authenticated Origin Pulls certificates",
  client_certificates: "Client certificates",
  mtls_certificates: "mTLS certificates",
  access_certificates: "Access mTLS certificates",
  gateway_certificates: "Gateway certificates",
};

/** "Custom certificates" → "custom certificates"; product names and acronyms keep their capitals. */
const inSentence = (label: string) =>
  /^(Authenticated|Access|Gateway|Origin CA|API|mTLS)/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);

/** Permission to add for optional resources the token can't read (decision 41). */
const RESOURCE_PERMISSION: Partial<Record<Source["coverage"][number]["resources"][number]["type"], string>> = {
  custom_certificates: "SSL and Certificates Read",
  custom_hostnames: "SSL and Certificates Read",
  origin_certificates: "SSL and Certificates Read",
  aop_certificates: "SSL and Certificates Read",
  client_certificates: "SSL and Certificates Read",
  mtls_certificates: "Account: SSL and Certificates Read",
  access_certificates: "Access: Mutual TLS Certificates Read",
  gateway_certificates: "Zero Trust Read",
};

function UsageCoverage({ usage }: { usage: NonNullable<Source["usage"]> }) {
  return (
    <li className="flex items-start gap-1.5">
      <span className="flex h-lh items-center">
        {usage.ok ? (
          <CheckCircleIcon size={16} className="text-kumo-success" aria-hidden="true" />
        ) : (
          <MinusCircleIcon size={16} className="text-kumo-subtle" aria-hidden="true" />
        )}
      </span>
      <span className="sr-only">{usage.ok ? "OK:" : "Not available:"}</span>
      <span className={usage.ok ? undefined : "text-kumo-subtle"}>
        {usage.ok
          ? `Token usage · audit logs${usage.partial ? ", catching up" : ""}`
          : "Token usage · add Account Settings Read to see it"}
      </span>
    </li>
  );
}

/** "Scheduled", "Manual · alex@…", or "Manual · Edge certificates · alex@…" for a scoped scan (decision 45). */
function runTrigger(run: SourcesResponse["recentRuns"][number]): string {
  if (run.trigger === "cron") return "Scheduled";
  const page = run.scope ? TYPE_PAGES.find((p) => p.slug === run.scope) : null;
  return ["Manual", page?.label, run.triggeredBy].filter(Boolean).join(" · ");
}

function Coverage({ source }: { source: Source }) {
  const resources = source.coverage.flatMap((c) => c.resources);
  if (resources.length === 0) return <span className="text-kumo-subtle">Not scanned yet</span>;
  const shown = resources.filter((r) => !r.optional || (r.ok && (r.count ?? 0) > 0) || (!r.ok && r.httpStatus !== 403));
  const empty = resources.filter((r) => r.optional && r.ok && (r.count ?? 0) === 0);
  const blocked = resources.filter((r) => r.optional && !r.ok && r.httpStatus === 403);
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {shown.map((r) => (
        <li key={r.type} className="flex items-start gap-1.5">
          <span className="flex h-lh items-center">
            {r.ok ? (
              <CheckCircleIcon size={16} className="text-kumo-success" aria-hidden="true" />
            ) : (
              <XCircleIcon size={16} className="text-kumo-danger" aria-hidden="true" />
            )}
          </span>
          <span className="sr-only">{r.ok ? "OK:" : "Failed:"}</span>
          <span>
            {RESOURCE_LABEL[r.type]}
            {r.type === "certificates" && r.zonesTotal !== undefined
              ? ` · ${r.zonesOk} of ${r.zonesTotal} zones`
              : r.ok && r.count !== null
                ? ` · ${formatNumber(r.count)}`
                : ""}
          </span>
        </li>
      ))}
      {empty.length > 0 && (
        <li className="flex items-start gap-1.5 text-kumo-subtle">
          <span className="flex h-lh items-center">
            <CheckCircleIcon size={16} aria-hidden="true" />
          </span>
          <span className="sr-only">OK:</span>
          <span>None found: {empty.map((r) => inSentence(RESOURCE_LABEL[r.type])).join(", ")}</span>
        </li>
      )}
      {blocked.map((r) => (
        <li key={r.type} className="flex items-start gap-1.5 text-kumo-subtle">
          <span className="flex h-lh items-center">
            <MinusCircleIcon size={16} aria-hidden="true" />
          </span>
          <span className="sr-only">Not available:</span>
          <span>
            {RESOURCE_LABEL[r.type]} · add {RESOURCE_PERMISSION[r.type] ?? "permission"} to see them
          </span>
        </li>
      ))}
      {source.usage && <UsageCoverage usage={source.usage} />}
    </ul>
  );
}

function LastResult({ source }: { source: Source }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <SourceStatusBadge status={source.status} />
      {source.consecutiveFailures > 1 && <span className="text-kumo-subtle">Failed {source.consecutiveFailures} scans in a row</span>}
      {source.lastScannedAt && source.status === "ok" && (
        <span className="text-kumo-subtle"><RelativeTime iso={source.lastScannedAt} /></span>
      )}
      {source.lastError && (
        <>
          <span className="text-kumo-danger">{source.lastError.message}</span>
          <span className="text-kumo-subtle">{source.lastError.hint}</span>
        </>
      )}
    </div>
  );
}

function TokenExpiry({ source }: { source: Source }) {
  const now = useNow();
  const token = source.token;
  if (!token) return <span className="text-kumo-subtle">—</span>;
  if (!token.expiresAt) {
    const badge = <CredentialStatusBadge status="no_expiry" />;
    return token.credentialId ? (
      <Link href={`/credentials/${token.credentialId}`} variant="plain" aria-label={`${source.secretName ?? source.label} token, No expiry`}>
        {badge}
      </Link>
    ) : (
      badge
    );
  }
  const left = Date.parse(token.expiresAt) - now;
  const status = left <= 0 ? "expired" : left <= 30 * DAY_MS ? "expiring" : null;
  const content = (
    <span className="flex flex-col items-start gap-1">
      {status && <CredentialStatusBadge status={status} />}
      <RelativeTime iso={token.expiresAt} />
      <span className="text-kumo-subtle">{formatDate(token.expiresAt)}</span>
    </span>
  );
  return token.credentialId ? (
    <Link href={`/credentials/${token.credentialId}`} variant="plain" aria-label={`${source.secretName ?? source.label} token, ${CREDENTIAL_STATUS[status ?? "ok"].label}`}>
      {content}
    </Link>
  ) : (
    content
  );
}

interface SourceActions {
  canManage: (source: Source) => boolean;
  onReplace: (source: Source) => void;
  onRemove: (source: Source) => void;
}

function SourceName({ source, actions }: { source: Source; actions: SourceActions }) {
  return (
    <div className="flex min-w-0 flex-col items-start">
      {/* Wraps instead of truncating: a dashboard source is identified only by its email (UI review #3). */}
      <span className="max-w-full font-medium wrap-anywhere">{source.label}</span>
      {source.secretName ? (
        <InlineCopyText value={source.secretName}>{source.secretName}</InlineCopyText>
      ) : (
        source.added && (
          <span className="max-w-full break-words text-kumo-subtle">
            {source.added.by.toLowerCase() === source.userEmail?.toLowerCase()
              ? `Added here, ${formatDate(source.added.at)}`
              : `Added here by ${source.added.by}, ${formatDate(source.added.at)}`}
          </span>
        )
      )}
      <span className="text-kumo-subtle">{source.kind === "account" ? "Account" : "User"}</span>
      {actions.canManage(source) && (
        <span className="mt-1.5 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => actions.onReplace(source)} aria-label={`Replace ${source.label}'s token`}>
            Replace token
          </Button>
          <Button size="sm" variant="secondary-destructive" onClick={() => actions.onRemove(source)} aria-label={`Remove ${source.label}'s token`}>
            Remove
          </Button>
        </span>
      )}
    </div>
  );
}

/** What to do about a token that no source monitors (decision 57). */
function UnknownAction({ token, myEmail, isAdmin, onAddMine }: { token: UnknownToken; myEmail: string; isAdmin: boolean; onAddMine: () => void }) {
  if (token.kind === "user" && token.ownerEmail) {
    if (token.ownerCovered) return <span>Shows up after the next scan of {token.ownerEmail}'s tokens. If it doesn't, check their source above.</span>;
    if (token.ownerEmail === myEmail) {
      return (
        <span>
          <Button size="sm" variant="secondary" onClick={onAddMine}>Add your token</Button>
        </span>
      );
    }
    return <span>Ask {token.ownerEmail} to add their user API token on this page.</span>;
  }
  if (token.kind === "account") {
    return isAdmin ? (
      <span>Add Account API Tokens Read to this account's source, or check whether the token was deleted.</span>
    ) : (
      <span>An admin can check this account's source, or whether the token was deleted.</span>
    );
  }
  return <span>Look this token up in the account's audit logs.</span>;
}

function UnknownTokenName({ token }: { token: UnknownToken }) {
  return (
    <div className="flex min-w-0 flex-col items-start">
      <span className={token.name ? "max-w-full font-medium wrap-anywhere" : "text-kumo-subtle"}>{token.name ?? "Unnamed token"}</span>
      <InlineCopyText value={token.tokenId}>{token.tokenId}</InlineCopyText>
    </div>
  );
}

const ownerText = (token: UnknownToken) =>
  token.kind === "user" ? (token.ownerEmail ?? "Unknown user") : token.kind === "account" ? "Account token" : "Unknown owner";
const accountsText = (token: UnknownToken) => token.accounts.map((a) => a.name ?? a.id).join(", ");

/** One account per line, so names like "Acme - Production" don't split at the hyphen. */
function AccountList({ token }: { token: UnknownToken }) {
  return (
    <ul className="m-0 list-none p-0">
      {token.accounts.map((a) => (
        <li key={a.id} className="wrap-anywhere">{a.name ?? a.id}</li>
      ))}
    </ul>
  );
}

function LastUse({ token }: { token: UnknownToken }) {
  return (
    <span className="flex flex-col">
      <RelativeTime iso={token.lastUsedAt} />
      {token.last?.ip && <span className="text-kumo-subtle wrap-anywhere">{token.last.ip}</span>}
      {token.last?.client && <span className="text-kumo-subtle">{token.last.client}</span>}
    </span>
  );
}

const UNKNOWN_SHOWN_FIRST = 10;

function UnknownTokens({ data, myEmail, isAdmin, onAddMine }: { data: SourcesResponse["unknownTokens"]; myEmail: string; isAdmin: boolean; onAddMine: () => void }) {
  // Long lists start short (UI review #5): the API can return up to 200 rows.
  const [showAll, setShowAll] = useState(false);
  useFocusRevealed(showAll, "unknown-tokens");
  // The first row "Show all" reveals takes focus, in whichever of the table and the cards is showing.
  const revealed = (i: number) => (i === UNKNOWN_SHOWN_FIRST ? { "data-revealed": "unknown-tokens", tabIndex: -1 } : {});
  const items = showAll ? data.items : data.items.slice(0, UNKNOWN_SHOWN_FIRST);
  const hidden = data.items.length - items.length;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Text as="h2" variant="heading">Tokens in the audit logs that aren't monitored</Text>
        <p className="m-0 text-base text-kumo-subtle">
          API tokens that made requests in the monitored accounts in the last 7 days, but that no source can see. A user token stays here
          until its owner adds a token; an account token shows up when an account source can't list it.
        </p>
      </div>
      {!data.available ? (
        <Banner
          variant="secondary"
          title="Can't check the audit logs"
          description="Add Account Settings Read to an account source to find API tokens that aren't monitored."
        />
      ) : data.items.length === 0 ? (
        <Empty size="sm" icon={<ShieldCheckIcon size={32} className="text-kumo-inactive" />} title="Every API token used in the last 7 days is monitored" />
      ) : (
        <>
          {/* A table only from 1280px, where its columns fit. Below its minimum width it scrolls instead of hiding What to do. */}
          <LayerCard className="hidden p-0 xl:block">
            <div className="overflow-x-auto">
              <Table layout="fixed" className="min-w-[920px]">
                <colgroup>
                  <col className="w-[190px]" />
                  <col className="w-[170px]" />
                  <col className="w-[140px]" />
                  <col className="w-[80px]" />
                  <col className="w-[140px]" />
                  <col />
                </colgroup>
                <Table.Header variant="compact">
                  <Table.Row>
                    <Table.Head>Token</Table.Head>
                    <Table.Head>Owner</Table.Head>
                    <Table.Head>Accounts</Table.Head>
                    <Table.Head>Requests</Table.Head>
                    <Table.Head>Last used</Table.Head>
                    <Table.Head>What to do</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {items.map((t, i) => (
                    <Table.Row key={t.tokenId} {...revealed(i)} className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-kumo-brand">
                      <Table.Cell className="align-top"><UnknownTokenName token={t} /></Table.Cell>
                      <Table.Cell className="align-top wrap-anywhere">{ownerText(t)}</Table.Cell>
                      <Table.Cell className="align-top"><AccountList token={t} /></Table.Cell>
                      <Table.Cell className="align-top">{formatNumber(t.requests)}</Table.Cell>
                      <Table.Cell className="align-top"><LastUse token={t} /></Table.Cell>
                      <Table.Cell className="align-top"><UnknownAction token={t} myEmail={myEmail} isAdmin={isAdmin} onAddMine={onAddMine} /></Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </LayerCard>
          <LayerCard className="p-0 xl:hidden">
            <ul className="m-0 list-none divide-y divide-kumo-hairline p-0 text-base">
              {items.map((t, i) => (
                <li
                  key={t.tokenId}
                  {...revealed(i)}
                  className="flex flex-col gap-2 px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-kumo-brand"
                >
                  <UnknownTokenName token={t} />
                  <span className="wrap-anywhere">{ownerText(t)} · {accountsText(t)}</span>
                  <span className="flex flex-wrap gap-x-1 text-kumo-subtle">
                    {formatNumber(t.requests)} {t.requests === 1 ? "request" : "requests"} · last used <RelativeTime iso={t.lastUsedAt} />
                  </span>
                  <UnknownAction token={t} myEmail={myEmail} isAdmin={isAdmin} onAddMine={onAddMine} />
                </li>
              ))}
            </ul>
          </LayerCard>
          {hidden > 0 && (
            <span>
              <Button variant="secondary" onClick={() => setShowAll(true)}>{`Show all ${formatNumber(data.items.length)} tokens`}</Button>
            </span>
          )}
          {showAll && data.truncated && <p className="m-0 text-base text-kumo-subtle">Showing the {formatNumber(data.items.length)} most recently used.</p>}
        </>
      )}
    </section>
  );
}

function SourcesBanners({ sources }: { sources: Source[] }) {
  const failing = sources.filter((s) => s.status === "failing" || s.status === "partial");
  const missing = sources.filter((s) => s.status === "missing_secret");
  const banners = [];
  if (failing.length) {
    const all = failing.length === sources.filter((s) => s.status !== "missing_secret").length && failing.every((s) => s.status === "failing");
    const one = failing[0];
    const failedResource = one.coverage.flatMap((c) => c.resources).find((r) => !r.ok);
    banners.push(
      <Banner
        key="failing"
        variant={all ? "error" : "alert"}
        className={all ? undefined : "text-kumo-default"}
        icon={<WarningIcon weight="fill" className={all ? undefined : "text-kumo-warning"} />}
        title={failing.length === 1 ? "1 source has scan errors" : `${failing.length} sources have scan errors`}
        description={
          failing.length === 1
            ? `${one.label}: ${failedResource ? RESOURCE_LABEL[failedResource.type] : "every resource"} failed in the last ${Math.max(1, one.consecutiveFailures)} ${one.consecutiveFailures === 1 ? "scan" : "scans"}. Those credentials aren't being refreshed.`
            : `${failing.slice(0, 3).map((s) => s.label).join(", ")}${failing.length > 3 ? `, and ${failing.length - 3} more` : ""} had errors in recent scans. Their affected credentials aren't being refreshed.`
        }
      />,
    );
  }
  if (missing.length) {
    banners.push(
      <Banner
        key="missing"
        variant="alert"
        className="text-kumo-default"
        icon={<WarningOctagonIcon weight="fill" className="text-kumo-warning" />}
        title={missing.length === 1 ? "1 source has no secret" : `${missing.length} sources have no secret`}
        description={`Run npx wrangler secret put ${missing[0].secretName} --name cf-token-expiration-notifier, then Scan now.`}
      />,
    );
  }
  return banners.length ? <div className="flex flex-col gap-3">{banners}</div> : null;
}

function UserCoverage({
  coverage,
  scanned,
  meCovered,
  onAdd,
}: {
  coverage: SourcesResponse["userCoverage"];
  scanned: boolean;
  meCovered: boolean;
  onAdd: () => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Text as="h2" variant="heading">User API token coverage</Text>
        <p className="m-0 text-base text-kumo-subtle">
          Cloudflare only shows a user's API tokens to that user, so each person adds their own read-only token here. Tokens created by members
          who aren't covered aren't monitored.
        </p>
      </div>
      {!meCovered && (
        <ActionBanner
          variant="secondary"
          icon={<UserIcon weight="fill" />}
          title="Your user API tokens aren't monitored"
          description="Add a read-only user API token, and you'll get reminders before your own tokens expire. It takes about two minutes."
          action={<Banner.Action variant="secondary" onClick={onAdd}>Add your token</Banner.Action>}
        />
      )}
      {!scanned ? (
        <p className="m-0 text-base text-kumo-subtle">Coverage appears after the first scan.</p>
      ) : coverage.available ? (
        // On a card surface so the meter's track contrasts in dark mode (the page background matches it).
        <LayerCard className="flex max-w-xl flex-col gap-1.5 px-5 py-4">
          <Meter
            label="Members covered"
            value={coverage.covered.length}
            max={Math.max(coverage.totalMembers, 1)}
            customValue={`${coverage.covered.length} of ${coverage.totalMembers}`}
            showValue
          />
          {coverage.unreadableAccounts.length > 0 && (
            <p className="m-0 text-base text-kumo-subtle">
              Members of {coverage.unreadableAccounts.join(", ")} aren't counted because their sources don't have Account Settings Read.
            </p>
          )}
        </LayerCard>
      ) : (
        <Banner
          variant="secondary"
          title="Can't show coverage"
          description="Add Account Settings Read to an account source to compare covered users with account members."
        />
      )}
      {coverage.covered.length > 0 && <p className="m-0 text-base">Covered: {coverage.covered.join(", ")}</p>}
      {coverage.uncovered.length > 0 && (
        <Collapsible.Root>
          <Collapsible.DefaultTrigger>{`Show ${formatNumber(coverage.uncovered.length)} members without coverage`}</Collapsible.DefaultTrigger>
          <Collapsible.DefaultPanel>
            <ul className="m-0 list-none columns-1 gap-6 p-0 text-base sm:columns-2 lg:columns-3">
              {coverage.uncovered.map((email) => (
                <li key={email} className="truncate">{email}</li>
              ))}
            </ul>
            {coverage.uncoveredTruncated && <p className="m-0 text-base text-kumo-subtle">and more</p>}
          </Collapsible.DefaultPanel>
        </Collapsible.Root>
      )}
    </section>
  );
}

export function SourcesPage() {
  useDocumentTitle("Sources");
  const [params, setParams] = useSearchParams();
  const status = useStatus();
  const sources = useSources();
  const scanNow = useScanNow();
  const me = useMe();
  const isAdmin = useIsAdmin();
  const data = sources.data;
  const myEmail = me.data?.email.toLowerCase() ?? "";

  const setParam = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );

  // Decision 56: the owner of a dashboard user token, or any admin, can replace or remove it.
  const actions: SourceActions = {
    canManage: (s) => s.origin === "dashboard" && (isAdmin || (Boolean(myEmail) && s.userEmail?.toLowerCase() === myEmail)),
    onReplace: (s) => setParam({ replace: s.id }),
    onRemove: (s) => setParam({ remove: s.id }),
  };
  const meCovered = !me.data || Boolean(data?.sources.some((s) => s.kind === "user" && s.userEmail?.toLowerCase() === myEmail));
  const addMine = () => setParam({ add: "user" });
  const replaceSource = data?.sources.find((s) => s.id === params.get("replace") && actions.canManage(s)) ?? null;
  const removeSource = data?.sources.find((s) => s.id === params.get("remove") && actions.canManage(s)) ?? null;

  const addButton = (variant: "primary" | "secondary" = "primary", className?: string) =>
    isAdmin ? (
      <Button variant={variant} icon={PlusIcon} onClick={() => setParam({ add: "1" })} className={className}>
        Add source
      </Button>
    ) : meCovered ? null : (
      <Button variant={variant} icon={PlusIcon} onClick={addMine} className={className}>
        Add your user API token
      </Button>
    );

  let body;
  if (sources.isError) {
    body = <ErrorBanner title="Couldn't load sources" error={sources.error} onRetry={() => void sources.refetch()} />;
  } else if (data && data.sources.length === 0) {
    body = (
      <Empty
        size="lg"
        icon={<PlugsConnectedIcon size={64} className="text-kumo-inactive" />}
        title="No sources configured"
        description="The scanner needs at least one read-only Cloudflare API token. An account token takes a few minutes and a deploy; a user token can be pasted here."
        contents={addButton()}
      />
    );
  } else {
    body = (
      <>
        {data && <SourcesBanners sources={data.sources} />}
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <ScanNowButton className="w-full sm:w-auto" />
          {addButton("secondary", "w-full sm:w-auto")}
        </div>
        <LayerCard className="hidden p-0 md:block">
          <Table layout="fixed">
            <colgroup>
              <col className="w-[240px]" />
              <col />
              <col className="w-[260px]" />
              <col className="w-[150px]" />
            </colgroup>
            <Table.Header variant="compact">
              <Table.Row>
                <Table.Head>Source</Table.Head>
                <Table.Head>Covers</Table.Head>
                <Table.Head>Last result</Table.Head>
                <Table.Head>Token expires</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {!data ? (
                <SkeletonRows columns={4} rows={3} />
              ) : (
                data.sources.map((s) => (
                  <Table.Row key={s.id}>
                    <Table.Cell><SourceName source={s} actions={actions} /></Table.Cell>
                    <Table.Cell><Coverage source={s} /></Table.Cell>
                    <Table.Cell><LastResult source={s} /></Table.Cell>
                    <Table.Cell><TokenExpiry source={s} /></Table.Cell>
                  </Table.Row>
                ))
              )}
            </Table.Body>
          </Table>
        </LayerCard>
        <LayerCard className="p-0 md:hidden">
          <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
            {data?.sources.map((s) => (
              <li key={s.id} className="flex flex-col gap-2 px-4 py-3">
                <SourceName source={s} actions={actions} />
                <Coverage source={s} />
                <LastResult source={s} />
                <div className="flex flex-col gap-1">
                  <span className="text-kumo-subtle">Token expires</span>
                  <TokenExpiry source={s} />
                </div>
              </li>
            ))}
          </ul>
        </LayerCard>

        {data ? (
          <UserCoverage coverage={data.userCoverage} scanned={data.sources.some((s) => s.lastScannedAt)} meCovered={meCovered} onAdd={addMine} />
        ) : (
          <SkeletonLine minWidth={48} maxWidth={96} />
        )}

        {data && <UnknownTokens data={data.unknownTokens} myEmail={myEmail} isAdmin={isAdmin} onAddMine={addMine} />}

        <section className="flex flex-col gap-1.5">
          <Text as="h2" variant="heading">Recent scans</Text>
          {data && data.recentRuns.length === 0 ? (
            <Empty
              size="sm"
              title="No scans yet"
              description={`The first scheduled scan runs at ${formatTime(data.schedule.nextAt)}.`}
              contents={<Button loading={scanNow.running} onClick={scanNow.run}>Scan now</Button>}
            />
          ) : (
            <>
              <LayerCard className="hidden p-0 md:block">
                <Table>
                  <Table.Header variant="compact">
                    <Table.Row>
                      <Table.Head>Started</Table.Head>
                      <Table.Head>Trigger</Table.Head>
                      <Table.Head>Duration</Table.Head>
                      <Table.Head>Result</Table.Head>
                      <Table.Head>Found</Table.Head>
                      <Table.Head>Alerts</Table.Head>
                      <Table.Head><span className="sr-only">Errors</span></Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {!data ? (
                      <SkeletonRows columns={7} rows={4} />
                    ) : (
                      data.recentRuns.map((run) => (
                        <Table.Row key={run.id}>
                          <Table.Cell>{formatAbsolute(run.startedAt)}</Table.Cell>
                          <Table.Cell>{runTrigger(run)}</Table.Cell>
                          <Table.Cell>{formatRunDuration(run.startedAt, run.finishedAt)}</Table.Cell>
                          <Table.Cell><RunStatusBadge status={run.status} /></Table.Cell>
                          <Table.Cell>{run.credentialsFound === null ? "—" : formatNumber(run.credentialsFound)}</Table.Cell>
                          <Table.Cell>{run.alertsSent === null ? "—" : formatNumber(run.alertsSent)}</Table.Cell>
                          <Table.Cell>
                            {run.errorCount > 0 && (
                              <Button variant="ghost" size="sm" onClick={() => setParam({ run: run.id })}>View errors</Button>
                            )}
                          </Table.Cell>
                        </Table.Row>
                      ))
                    )}
                  </Table.Body>
                </Table>
              </LayerCard>
              <LayerCard className="p-0 md:hidden">
                <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
                  {data?.recentRuns.map((run) => (
                    <li key={run.id} className="flex flex-col gap-1 px-4 py-3">
                      <span className="flex items-center justify-between gap-2">
                        <span>{formatAbsolute(run.startedAt)}</span>
                        <RunStatusBadge status={run.status} />
                      </span>
                      <span className="text-kumo-subtle">{runTrigger(run)}</span>
                      <span className="text-kumo-subtle">
                        Found {run.credentialsFound ?? "—"} · Alerts {run.alertsSent ?? "—"}
                      </span>
                      {run.errorCount > 0 && (
                        <span><Button variant="ghost" size="sm" onClick={() => setParam({ run: run.id })}>View errors</Button></span>
                      )}
                    </li>
                  ))}
                </ul>
              </LayerCard>
            </>
          )}
        </section>
      </>
    );
  }

  return (
    <ResourceListPage
      title="Sources"
      description="Read-only Cloudflare API tokens the scanner uses. Account tokens are Worker secrets; user tokens can also be added here and are stored encrypted. Token values are never shown."
    >
      <div className="flex flex-col gap-4">
        {status.data ? <FreshnessLine status={status.data} showSchedule /> : status.isError ? null : <SkeletonLine minWidth={48} maxWidth={64} />}
        {status.data && <PageBanners status={status.data} scan={false} />}
        {body}
      </div>
      <ScanErrorsDialog runId={params.get("run")} onOpenChange={(open) => !open && setParam({ run: null })} />
      <AddSourceDialog
        open={params.get("add") === "1" || params.get("add") === "user" || Boolean(replaceSource)}
        initialKind={params.get("add") === "user" ? "user" : "account"}
        replace={replaceSource}
        onOpenChange={(open) => !open && setParam({ add: null, replace: null })}
      />
      <RemoveSourceDialog source={removeSource} onOpenChange={(open) => !open && setParam({ remove: null })} />
    </ResourceListPage>
  );
}
