// OAuth (decision 63): who signs in to the Cloudflare API with OAuth (cf CLI, Wrangler, MCP servers), from the monitored
// accounts' audit logs, and the managed OAuth settings of Access applications (decision 61, moved from Sources).
import { useState, type ReactNode } from "react";
import { Banner, Button, Empty, InlineCopyText, LayerCard, LayerDialog, Link, SkeletonLine, Table, Text } from "@cloudflare/kumo";
import { useSearchParams } from "react-router";
import { SignInIcon } from "@phosphor-icons/react";
import { NETWORK_LABEL } from "../../shared/network.ts";
import { useOAuth, useStatus } from "../api/queries";
import type { OAuthPerson, OAuthSignIns } from "../api/types";
import { Breakable } from "../components/Breakable";
import { ErrorBanner, SkeletonRows } from "../components/common";
import { FreshnessLine } from "../components/FreshnessLine";
import { OverflowList } from "../components/OverflowList";
import { PageBanners } from "../components/PageBanners";
import { RelativeTime } from "../components/RelativeTime";
import { ScanNowButton } from "../components/ScanNow";
import { ResourceListPage } from "../components/kumo/resource-list/resource-list";
import { formatNumber, plural } from "../lib/format";
import { useFocusRevealed } from "../lib/focus";
import { useDocumentTitle } from "../lib/use-document-title";
import { ManagedOAuth } from "./oauth/ManagedOAuth";

/** Each person's own OAuth authorizations, in their profile (the only place Cloudflare lists them). */
const AUTHORIZATIONS_URL = "https://dash.cloudflare.com/?to=/profile/access-management/authorization";
const SHOWN_FIRST = 10;
/** The account ID in an audit log path; the account's name is already shown, so the ID is shortened. */
const ACCOUNT_IN_PATH = /^\/accounts\/[0-9a-f]{32}/;

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {children} <Link.ExternalIcon />
      <span className="sr-only"> (opens in a new tab)</span>
    </Link>
  );
}

/** One fact in a person's list item: label and value side by side. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-kumo-subtle">{label}</dt>
      <dd className="m-0 min-w-0">{children}</dd>
    </>
  );
}

const shortId = (id: string) => (id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-8)}` : id);
const personName = (p: OAuthPerson) => p.email ?? `unknown user ${p.userId.slice(0, 8)}`;

/** Email (or "Unknown user" and the ID), then when they were last seen. `heading` in the list, where each person is an h3. */
function PersonName({ person, heading = false }: { person: OAuthPerson; heading?: boolean }) {
  const Name = heading ? "h3" : "span";
  return (
    <div className="flex min-w-0 flex-col items-start">
      {/* Long emails wrap after their dots and @, like application names (Breakable), and mid-word only as a last resort. */}
      <Name className={person.email ? "m-0 max-w-full text-base font-medium break-words" : "m-0 text-base font-normal text-kumo-subtle"}>
        {person.email ? <Breakable text={person.email} /> : "Unknown user"}
      </Name>
      {!person.email && (
        <span title={person.userId}>
          <InlineCopyText value={person.userId} labels={{ copyAction: `Copy user ID ${shortId(person.userId)}` }}>
            {shortId(person.userId)}
          </InlineCopyText>
        </span>
      )}
      <span className="text-kumo-subtle">
        Last seen <RelativeTime iso={person.lastSeenAt} />
      </span>
    </div>
  );
}

/** Clients, most used first. The count stays whole and wraps after the name (decision 68). */
function Clients({ person }: { person: OAuthPerson }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {person.clients.map((c) => (
        <li key={c.client ?? ""} className="wrap-anywhere">
          {c.client ?? "No user agent"} <span className="whitespace-nowrap text-kumo-subtle">· {plural(c.requests, "request")}</span>
        </li>
      ))}
    </ul>
  );
}

function Accounts({ person }: { person: OAuthPerson }) {
  return <OverflowList items={person.accounts.map((a) => a.name ?? a.id)} visible={3} more={(n) => `Show all ${formatNumber(n)} accounts`} lines spaced />;
}

/** IP addresses with their network; the network stays whole and wraps after the address. */
function Ips({ person }: { person: OAuthPerson }) {
  return (
    <OverflowList
      items={person.ips.map((ip) => ip.ip)}
      visible={3}
      more={(n) => `Show all ${formatNumber(n)} IP addresses`}
      lines
      spaced
      render={(ip) => {
        const network = person.ips.find((i) => i.ip === ip)?.network;
        return (
          <>
            {ip} {network && <span className="whitespace-nowrap text-kumo-subtle">· {NETWORK_LABEL[network]}</span>}
          </>
        );
      }}
    />
  );
}

/** "{n} requests", "{n} changes", "{n} failed", leaving out zeros (the requests count always shows). */
const requestParts = (p: OAuthPerson) =>
  [plural(p.requests, "request"), p.changes ? plural(p.changes, "change") : null, p.errors ? `${formatNumber(p.errors)} failed` : null].filter(
    (part): part is string => part !== null,
  );

/** Opens the recent changes dialog. Every row has the same visible label, so the person is in the accessible name. */
function ViewChanges({ person, onOpen }: { person: OAuthPerson; onOpen: (userId: string) => void }) {
  if (person.recentChanges.length === 0) return null;
  return (
    // The ghost button's 8px padding pulled back, so its label lines up with the text above it. A flex box, so the
    // negative margin can't make the button wrap onto a line of its own.
    <div className="-ml-2 flex">
      <Button variant="ghost" size="sm" data-changes-for={person.userId} onClick={() => onOpen(person.userId)}>
        View changes<span className="sr-only"> by {personName(person)}</span>
      </Button>
    </div>
  );
}

/** Decision 68: a person's recent changes, opened from View changes (`?changes=`), like Sources' scan errors dialog. */
function ChangesDialog({ person, accountNames, onOpenChange }: { person: OAuthPerson | undefined; accountNames: Map<string, string | null>; onOpenChange: (open: boolean) => void }) {
  // Keeps the last person while the dialog animates closed.
  const [shown, setShown] = useState(person);
  if (person && person !== shown) setShown(person);
  const p = person ?? shown;
  const count = p?.recentChanges.length ?? 0;
  const several = (p?.accounts.length ?? 0) > 1;
  return (
    <LayerDialog.Root
      open={Boolean(person)}
      onOpenChange={onOpenChange}
      // Opened from the button, the dialog gives focus back to it. Opened from the URL, nothing had focus, so focus goes
      // to that person's View changes button (in whichever of the table and the list is showing).
      onOpenChangeComplete={(open) => {
        if (open || !shown) return;
        const userId = shown.userId;
        // After the dialog's own focus handling: act only if focus was left on the page body or in the closed dialog.
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active && active !== document.body && active.isConnected && !active.closest('[role="dialog"]')) return;
          [...document.querySelectorAll<HTMLElement>(`[data-changes-for="${CSS.escape(userId)}"]`)].find((el) => el.offsetParent !== null)?.focus();
        });
      }}
    >
      <LayerDialog.Content size="lg">
        <LayerDialog.Title>Recent changes · {p?.email ?? "Unknown user"}</LayerDialog.Title>
        <LayerDialog.Description>
          {p && p.changes > count
            ? `The ${formatNumber(count)} newest of ${formatNumber(p.changes)} changes in the last 7 days.`
            : `${plural(count, "change")} in the last 7 days.`}
        </LayerDialog.Description>
        <LayerDialog.Body>
          <ol className="m-0 flex w-0 min-w-full list-none flex-col gap-3 p-0 text-base">
            {p?.recentChanges.map((c, i) => (
              <li key={`${c.at}-${i}`} className="flex min-w-0 flex-col">
                <span className="flex flex-wrap gap-x-2">
                  <span className="font-medium">{c.action ?? `${c.method ?? ""} request`}</span>
                  {c.status !== null && c.status >= 400 && <span className="text-kumo-danger">HTTP {c.status}</span>}
                </span>
                {c.path && (
                  <span className="font-mono text-[0.9em] text-kumo-subtle wrap-anywhere" title={c.path}>
                    {`${c.method ?? ""} ${c.path.replace(ACCOUNT_IN_PATH, "/accounts/…")}`.trim()}
                  </span>
                )}
                <span className="text-kumo-subtle">
                  {/* No detail page shows the absolute time, so it's reachable by keyboard here (tooltip on focus). */}
                  <RelativeTime iso={c.at} focusable />
                  {[several ? (accountNames.get(c.accountId) ?? c.accountId) : null, c.client, c.ip].filter(Boolean).map((part) => ` · ${part}`)}
                </span>
              </li>
            ))}
          </ol>
        </LayerDialog.Body>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** The sign-ins table's columns, shared with its skeleton so nothing shifts when the data loads (decision 68). */
function SignInsColumns() {
  return (
    <colgroup>
      <col className="w-[24%]" />
      <col className="w-[24%]" />
      <col className="w-[16%]" />
      <col className="w-[20%]" />
      <col />
    </colgroup>
  );
}

const SIGN_INS_HEADERS = ["Person", "Clients", "Accounts", "IP addresses", "Requests"];

const names = (accounts: OAuthSignIns["accounts"]) => accounts.map((a) => a.name ?? a.id).join(", ");

/** The first person "Show all" reveals takes focus, in whichever of the table and the list is showing. */
const REVEALED_RING = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-kumo-brand";

function SignIns({ data, onOpenChanges }: { data: OAuthSignIns; onOpenChanges: (userId: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  useFocusRevealed(showAll, "oauth-people");
  const revealed = (i: number) => (i === SHOWN_FIRST ? { "data-revealed": "oauth-people", tabIndex: -1 } : {});
  const people = showAll ? data.people : data.people.slice(0, SHOWN_FIRST);
  const hidden = data.people.length - people.length;
  const noPermission = data.accounts.filter((a) => a.state === "no_permission");
  const failing = data.accounts.filter((a) => a.state === "failing");
  return (
    <section className="flex flex-col gap-3 text-base" aria-labelledby="sign-ins-heading">
      <SignInsIntro />
      {!data.checked ? (
        <p className="m-0 text-kumo-subtle">OAuth sign-ins appear after the next scan of all credentials. Select Scan now to check them now.</p>
      ) : !data.available ? (
        <Banner
          variant="secondary"
          title="Can't check the audit logs"
          description="Add Account Settings Read to an account source to see who signs in with OAuth. It also shows who uses each API token."
        />
      ) : data.people.length === 0 ? (
        <Empty size="sm" icon={<SignInIcon size={32} className="text-kumo-inactive" />} title="No OAuth sign-ins in the last 7 days" />
      ) : (
        <>
          {/* Decision 68: one table like Sources' unknown tokens, from 1280px; the same width and first column as managed OAuth below. */}
          <LayerCard className="hidden p-0 text-pretty xl:block">
            <div className="overflow-x-auto">
              <Table layout="fixed" className="min-w-[900px]">
                <SignInsColumns />
                <Table.Header variant="compact">
                  <Table.Row>
                    {SIGN_INS_HEADERS.map((h) => <Table.Head key={h}>{h}</Table.Head>)}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {people.map((p, i) => (
                    <Table.Row key={p.userId} {...revealed(i)} className={REVEALED_RING}>
                      <Table.Cell className="align-top"><PersonName person={p} /></Table.Cell>
                      <Table.Cell className="align-top"><Clients person={p} /></Table.Cell>
                      <Table.Cell className="align-top"><Accounts person={p} /></Table.Cell>
                      <Table.Cell className="align-top"><Ips person={p} /></Table.Cell>
                      <Table.Cell className="align-top">
                        <div className="flex flex-col items-start">
                          {requestParts(p).map((part, j) => (
                            <span key={part} className={j === 0 ? undefined : "text-kumo-subtle"}>{part}</span>
                          ))}
                          {p.recentChanges.length > 0 && (
                            <div className="mt-1.5">
                              <ViewChanges person={p} onOpen={onOpenChanges} />
                            </div>
                          )}
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </LayerCard>
          <LayerCard className="p-0 text-pretty xl:hidden">
            <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
              {people.map((p, i) => (
                <li key={p.userId} {...revealed(i)} className={`flex min-w-0 flex-col gap-2.5 px-4 py-3 ${REVEALED_RING}`}>
                  <PersonName person={p} heading />
                  {/* A fixed label column from 640px, so values line up. */}
                  {/* A fixed label column, so values line up from person to person; the facts in the table's order. */}
                  <dl className="m-0 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 sm:grid-cols-[7rem_1fr]">
                    <Fact label="Clients"><Clients person={p} /></Fact>
                    <Fact label={p.accounts.length === 1 ? "Account" : "Accounts"}><Accounts person={p} /></Fact>
                    <Fact label={p.ips.length === 1 ? "IP address" : "IP addresses"}><Ips person={p} /></Fact>
                    <Fact label="Requests">
                      {requestParts(p).map((part, j) => (
                        <span key={part}>
                          {j > 0 && " · "}
                          <span className="whitespace-nowrap">{part}</span>
                        </span>
                      ))}
                    </Fact>
                  </dl>
                  <ViewChanges person={p} onOpen={onOpenChanges} />
                </li>
              ))}
            </ul>
          </LayerCard>
        </>
      )}
      {hidden > 0 && (
        <span>
          <Button variant="secondary" onClick={() => setShowAll(true)}>
            {`Show all ${formatNumber(data.people.length)} people`}
          </Button>
        </span>
      )}
      {data.truncated && <p className="m-0 text-kumo-subtle">Only the 200 most recent people are shown.</p>}
      {data.available && noPermission.length > 0 && (
        <p className="m-0 text-kumo-subtle">
          The audit logs of {names(noPermission)} aren't read because {noPermission.length === 1 ? "its source doesn't" : "their sources don't"} have
          Account Settings Read.
        </p>
      )}
      {data.available && failing.length > 0 && (
        <p className="m-0 text-kumo-subtle">The audit logs of {names(failing)} couldn't be read in the last scan. Sources shows the error.</p>
      )}
    </section>
  );
}

function SignInsIntro() {
  return (
    <div className="flex flex-col gap-1.5">
      <Text as="h2" variant="heading" id="sign-ins-heading">
        Cloudflare API sign-ins
      </Text>
      <p className="m-0 text-kumo-subtle">
        People who used an OAuth sign-in in the monitored accounts in the last 7 days, such as <code className="font-mono text-[0.9em]">npx cf auth login</code>,{" "}
        <code className="font-mono text-[0.9em]">wrangler login</code>, or an MCP server, from the accounts' audit logs. Cloudflare doesn't list OAuth
        authorizations or when they end; each person can see and revoke theirs in{" "}
        <ExternalLink href={AUTHORIZATIONS_URL}>Manage OAuth authorizations</ExternalLink> on their profile.
      </p>
    </div>
  );
}

/** Shaped like the sign-ins section: heading, description, then the table (from 1280px) or the list. */
function SignInsSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <span className="sr-only">Loading OAuth</span>
      <SkeletonLine minWidth={20} maxWidth={30} blockHeight={24} />
      <SkeletonLine minWidth={40} maxWidth={55} />
      <SkeletonLine minWidth={40} maxWidth={55} />
      <LayerCard className="hidden p-0 xl:block">
        <Table layout="fixed" className="min-w-[900px]">
          <SignInsColumns />
          <Table.Header variant="compact">
            <Table.Row>
              {SIGN_INS_HEADERS.map((h) => <Table.Head key={h}>{h}</Table.Head>)}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            <SkeletonRows columns={5} rows={3} />
          </Table.Body>
        </Table>
      </LayerCard>
      <LayerCard className="p-0 xl:hidden">
        <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="flex flex-col gap-2 px-4 py-3">
              <SkeletonLine minWidth={35} maxWidth={50} />
              <SkeletonLine minWidth={50} maxWidth={75} />
              <SkeletonLine minWidth={40} maxWidth={65} />
            </li>
          ))}
        </ul>
      </LayerCard>
    </div>
  );
}

export function OAuthPage() {
  useDocumentTitle("OAuth");
  const status = useStatus();
  const oauth = useOAuth();
  const data = oauth.data;
  const [params, setParams] = useSearchParams();
  const setChanges = (userId: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (userId) next.set("changes", userId);
        else next.delete("changes");
        return next;
      },
      { replace: true },
    );
  const changesId = params.get("changes");
  const changesFor = changesId ? data?.signIns.people.find((p) => p.userId === changesId && p.recentChanges.length > 0) : undefined;
  const accountNames = new Map((data?.signIns.accounts ?? []).map((a) => [a.id, a.name]));
  return (
    <ResourceListPage
      title="OAuth"
      description="Who signs in to the Cloudflare API with OAuth, and Access applications that issue OAuth tokens to CLIs and AI agents. OAuth sign-ins don't have expiry dates the monitor can read, so they aren't credentials and don't send alerts."
    >
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          {status.data ? <FreshnessLine status={status.data} /> : status.isError ? null : <SkeletonLine minWidth={30} maxWidth={45} />}
          <ScanNowButton className="shrink-0 self-start md:self-auto" />
        </div>
        {status.data && <PageBanners status={status.data} />}
        {oauth.isError && !data ? (
          <ErrorBanner title="Couldn't load OAuth" error={oauth.error} onRetry={() => void oauth.refetch()} />
        ) : !data ? (
          <SignInsSkeleton />
        ) : (
          <>
            <SignIns data={data.signIns} onOpenChanges={setChanges} />
            <ManagedOAuth data={data.managedOAuth} />
          </>
        )}
      </div>
      <ChangesDialog person={changesFor} accountNames={accountNames} onOpenChange={(open) => !open && setChanges(null)} />
    </ResourceListPage>
  );
}
