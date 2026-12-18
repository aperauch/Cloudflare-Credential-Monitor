import type { ReactNode } from "react";
import { useCallback, useMemo } from "react";
import { Navigate, useSearchParams } from "react-router";
import { LayerCard, Link, SkeletonLine, Table, Text } from "@cloudflare/kumo";
import { CheckCircleIcon } from "@phosphor-icons/react";
import { TYPE_LABEL, TYPE_PAGES } from "../../shared/labels.ts";
import { useOverview, useStatus } from "../api/queries";
import type { OverviewResponse } from "../api/types";
import { BarChart } from "../components/BarChart";
import { ErrorBanner } from "../components/common";
import { FreshnessLine } from "../components/FreshnessLine";
import { PageBanners } from "../components/PageBanners";
import { RelativeTime } from "../components/RelativeTime";
import { ScanNowButton } from "../components/ScanNow";
import { CredentialStatusBadge } from "../components/status";
import { TimeRangePicker, type RangeChoice } from "../components/TimeRangePicker";
import { ResourceListPage } from "../components/kumo/resource-list/resource-list";
import { formatDate, formatNumber, plural } from "../lib/format";
import { rangeFromParams } from "../lib/time-range";
import { useZoneChoice, zoneOffsetMinutes } from "../lib/time-zone";
import { useDocumentTitle } from "../lib/use-document-title";
import { useNow } from "../lib/use-now";

/** The credential list used to be at `/`; older digest emails and bookmarks link to `/?view=…`. */
const LIST_PARAMS = ["view", "q", "type", "scope", "status", "sort", "dir", "page"];

export function OverviewPage() {
  const [params] = useSearchParams();
  if (LIST_PARAMS.some((p) => params.has(p))) return <Navigate to={`/credentials?${params}`} replace />;
  return <Overview />;
}

/** Overview (decision 42): the state of every credential now, and what the monitor did in a time range. */
function Overview() {
  useDocumentTitle("Overview");
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const [zone, setZone] = useZoneChoice();
  const rangeKey = `${params.get("range") ?? ""}|${params.get("from") ?? ""}|${params.get("to") ?? ""}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recompute presets when the URL changes, not every minute
  const range = useMemo(() => rangeFromParams(params, now, zone), [rangeKey, zone]);
  const status = useStatus();
  const overview = useOverview(range, zoneOffsetMinutes(zone));
  const data = overview.data;

  const setRange = useCallback(
    (choice: RangeChoice) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("range");
          next.delete("from");
          next.delete("to");
          if ("preset" in choice) {
            if (choice.preset !== "7d") next.set("range", choice.preset);
          } else {
            next.set("from", new Date(choice.from).toISOString());
            next.set("to", new Date(choice.to).toISOString());
          }
          return next;
        },
        { replace: false },
      ),
    [setParams],
  );

  return (
    <ResourceListPage title="Overview" description="Expiry status for every monitored credential, and what the monitor did in the time range you choose.">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          {status.data ? <FreshnessLine status={status.data} /> : <SkeletonLine minWidth={48} maxWidth={64} />}
          <ScanNowButton label="Scan all now" className="shrink-0 self-start md:self-auto" />
        </div>
        {status.data && <PageBanners status={status.data} />}
        {overview.isError && !data ? (
          <ErrorBanner title="Couldn't load the overview" error={overview.error} onRetry={() => void overview.refetch()} />
        ) : (
          <>
            <Section title="Right now" headingId="now">
              <NowBento data={data} />
            </Section>
            <Section
              title="Activity"
              headingId="activity"
              action={<TimeRangePicker value={range} zone={zone} onChange={setRange} onZoneChange={setZone} />}
              note={`Alerts, notifications, scans, API token requests, and OAuth sign-ins ${range.preset ? `in the ${range.label.toLowerCase()}` : `from ${range.label}`}.${zone === "utc" && range.preset ? " Times are in UTC." : ""}`}
            >
              <ActivityBento data={data} utc={zone === "utc"} />
            </Section>
          </>
        )}
      </div>
    </ResourceListPage>
  );
}

function Section({
  title,
  headingId,
  action,
  note,
  children,
}: {
  title: string;
  headingId: string;
  action?: ReactNode;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${headingId}-heading`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <Text as="h2" variant="heading" id={`${headingId}-heading`}>
            {title}
          </Text>
          {note && <p className="m-0 text-base text-kumo-subtle">{note}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- bento layout (decision 48)
//
// Each section is one grid. From 1280px it has 12 columns and cards span rows and columns so they fit together
// without gaps; below that it's 2 columns (stat cards in pairs, lists and charts full width). Cards fill their grid
// cell (`h-full`) and push links and charts to the bottom, so stretched cards still line up.

const card = "h-full min-w-0";

// Grid placement. Phones and tablets: 2 columns. 1024px: 6 columns. 1280px: 12 columns.
// Right now at 1280px: the hero spans 2 rows beside 4 stat cards, Next to expire runs down the right side,
// and By type fills the bottom left.
const HERO = "col-span-2 lg:row-span-2 xl:col-span-3";
const SMALL = "lg:col-span-2";
const NEXT = "col-span-2 lg:col-span-6 xl:col-span-4 xl:col-start-9 xl:row-span-3 xl:row-start-1";
const BY_TYPE = "col-span-2 lg:col-span-6 xl:col-span-8";
// Activity at 1280px: notifications (with its chart) over Alerts, Scans, and OAuth, and API token requests down the right.
// At 1024px notifications is full width, Alerts, Scans, and OAuth share the next row, and API token requests goes below.
const NOTIFICATIONS = "col-span-2 lg:col-span-6 xl:col-span-7";
const ALERTS = "lg:col-span-2 xl:col-span-3";
const SCANS = "lg:col-span-2 xl:col-span-2";
const OAUTH = "col-span-2 lg:col-span-2 xl:col-span-2";
const USAGE = "col-span-2 lg:col-span-6 xl:col-span-5 xl:col-start-8 xl:row-span-2 xl:row-start-1";

function NowBento({ data }: { data: OverviewResponse | undefined }) {
  if (!data) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-6 xl:grid-cols-12">
        <SkeletonCard className={HERO} lines={5} />
        <SkeletonCard className={`${SMALL} xl:col-span-3`} />
        <SkeletonCard className={`${SMALL} xl:col-span-2`} />
        <SkeletonCard className={`${SMALL} xl:col-span-3`} />
        <SkeletonCard className={`${SMALL} xl:col-span-2`} />
        <SkeletonCard className={NEXT} lines={10} />
        <SkeletonCard className={BY_TYPE} lines={7} />
      </div>
    );
  }
  const c = data.credentials;
  const next = c.nextToExpire[0];
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-6 xl:grid-cols-12">
      <NeedActionCard data={data} className={HERO} />
      <StatCard
        className={`${SMALL} xl:col-span-3`}
        label="Expire in the next 30 days"
        value={formatNumber(c.expiringNext30)}
        detail={next ? `Next: ${next.name}, ${formatDate(next.expiresAt)}` : "Nothing expires soon"}
        href={c.expiringNext30 ? "/credentials?view=all&sort=expires" : undefined}
        linkText="Sort by expiry"
      />
      <StatCard
        className={`${SMALL} xl:col-span-2`}
        label="No expiry date"
        value={formatNumber(c.noExpiry)}
        detail="Review for rotation"
        href={c.noExpiry ? "/credentials?view=no-expiry" : undefined}
        linkText="Review"
      />
      <StatCard
        className={`${SMALL} xl:col-span-3`}
        label="Monitored credentials"
        value={formatNumber(c.total)}
        detail={[`${data.sources.ok} of ${plural(data.sources.total, "source")} OK`, c.muted ? `${formatNumber(c.muted)} muted` : null]
          .filter(Boolean)
          .join(" · ")}
        href="/credentials"
        linkText="All credentials"
      />
      <StatCard
        className={`${SMALL} xl:col-span-2`}
        label="Admins"
        value={formatNumber(data.people.admins)}
        detail={`${plural(data.people.viewers, "viewer")} · ${plural(data.channels.enabled, "channel")} on`}
        href="/admins"
        linkText="Manage"
      />
      <NextToExpireCard data={data} className={NEXT} />
      <ByTypeCard data={data} className={BY_TYPE} />
    </div>
  );
}

function ActivityBento({ data, utc }: { data: OverviewResponse | undefined; utc: boolean }) {
  if (!data) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-6 xl:grid-cols-12">
        <SkeletonCard className={NOTIFICATIONS} lines={6} />
        <SkeletonCard className={ALERTS} />
        <SkeletonCard className={SCANS} />
        <SkeletonCard className={OAUTH} />
        <SkeletonCard className={USAGE} lines={9} />
      </div>
    );
  }
  const a = data.activity;
  const c = data.credentials;
  const o = data.oauth;
  const scansDetail =
    joinParts([
      [a.scans.partial, "partial"],
      [a.scans.failed, "failed"],
    ]) ||
    (a.scans.total
      ? ["All succeeded", joinParts([[c.firstSeen, "new"], [c.removed, "removed"]])].filter(Boolean).join(" · ")
      : "No scans ran");
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-6 xl:grid-cols-12">
      <NotificationsCard data={data} utc={utc} className={NOTIFICATIONS} />
      <StatCard
        className={ALERTS}
        label="Alerts"
        value={formatNumber(a.alertsCreated)}
        detail={
          joinParts([
            [a.alertsByKind.expired ?? 0, "expired"],
            [a.alertsByKind.threshold ?? 0, "threshold"],
            [a.alertsByKind.attention ?? 0, "attention"],
            [a.alertsByKind.source_failing ?? 0, "source"],
          ]) || "No new alerts"
        }
        href="/alerts"
        linkText="Alert history"
      />
      <StatCard className={SCANS} label="Scans" value={formatNumber(a.scans.total)} detail={scansDetail} href="/sources" linkText="Sources" />
      <StatCard
        className={OAUTH}
        label="OAuth users"
        value={o.available ? formatNumber(o.people) : "—"}
        detail={
          !o.checked
            ? "After the next scan"
            : o.available
              ? [
                  o.people ? joinParts([[o.changes, o.changes === 1 ? "change" : "changes"]]) || "No changes" : "No sign-ins",
                  o.flaggedApps ? plural(o.flaggedApps, "Access app to review", "Access apps to review") : null,
                  // Sign-ins are kept 8 days, like token usage.
                  o.since && Date.parse(o.since) > Date.parse(data.range.from) ? "Kept for 8 days" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "Needs Account Settings Read"
        }
        href={o.flaggedApps && !o.people ? "/oauth#managed-oauth" : "/oauth"}
        linkText="OAuth"
      />
      <UsageCard data={data} utc={utc} className={USAGE} />
    </div>
  );
}

function StatCard({
  label,
  value,
  detail,
  href,
  linkText,
  className = "",
}: {
  label: string;
  value: string;
  detail?: ReactNode;
  href?: string;
  linkText?: string;
  className?: string;
}) {
  return (
    <LayerCard className={`${card} px-4 py-3 sm:px-5 sm:py-4 ${className}`}>
      <div className="flex h-full flex-col gap-1">
        <span className="text-base text-kumo-subtle">{label}</span>
        <span className="font-heading text-2xl font-semibold tabular-nums sm:text-3xl">{value}</span>
        {detail && <span className="text-base text-kumo-subtle">{detail}</span>}
        {href && (
          <span className="mt-auto pt-1 text-base">
            <Link href={href}>{linkText ?? "View"}</Link>
          </span>
        )}
      </div>
    </LayerCard>
  );
}

function SkeletonCard({ className = "", lines = 2 }: { className?: string; lines?: number }) {
  return (
    <LayerCard className={`${card} px-5 py-4 ${className}`}>
      <div className="flex flex-col gap-2">
        <SkeletonLine minWidth={16} maxWidth={28} />
        <SkeletonLine minWidth={48} maxWidth={72} blockHeight={32} />
        {Array.from({ length: lines }, (_, i) => (
          <SkeletonLine key={i} minWidth={24} maxWidth={52} />
        ))}
      </div>
    </LayerCard>
  );
}

/** Card heading row: a title and an optional link on the right. */
function CardHeader({ title, href, linkText }: { title: string; href?: string; linkText?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <Text as="h3" variant="heading">
        {title}
      </Text>
      {href && (
        <Link href={href} className="shrink-0 text-base">
          {linkText}
        </Link>
      )}
    </div>
  );
}

function joinParts(parts: [number, string][]): string {
  const shown = parts.filter(([n]) => n > 0).map(([n, text]) => `${formatNumber(n)} ${text}`);
  return shown.length ? shown.join(" · ") : "";
}

/** The hero card: how many credentials need action, split by status with a proportional bar. */
function NeedActionCard({ data, className }: { data: OverviewResponse; className: string }) {
  const c = data.credentials;
  const rows = [
    { status: "attention" as const, label: "Need attention", count: c.attention, bar: "bg-kumo-danger" },
    { status: "expired" as const, label: "Expired", count: c.expired, bar: "bg-kumo-danger/50" },
    { status: "expiring" as const, label: "Expiring", count: c.expiring, bar: "bg-kumo-warning" },
  ];
  // Where the work is: type pages with credentials that need action, most first.
  const pages = TYPE_PAGES.map((page) => ({
    page,
    count: c.byType.filter((t) => page.types.includes(t.type)).reduce((n, t) => n + t.needsAction, 0),
  }))
    .filter((p) => p.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);
  return (
    <LayerCard className={`${card} px-5 py-4 ${className}`}>
      <div className="flex h-full flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-base text-kumo-subtle">Need action</span>
          <span className="font-heading text-4xl font-semibold tabular-nums sm:text-5xl">{formatNumber(c.needsAction)}</span>
        </div>
        {c.needsAction > 0 ? (
          <>
            <div aria-hidden="true" className="flex h-2 gap-0.5 overflow-hidden rounded-full">
              {rows
                .filter((r) => r.count > 0)
                .map((r) => (
                  <span key={r.status} className={r.bar} style={{ width: `${(r.count / c.needsAction) * 100}%` }} />
                ))}
            </div>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-base">
              {rows.map((r) => (
                <li key={r.status} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2">
                    <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-sm ${r.bar}`} />
                    {r.count > 0 ? <Link href={`/credentials?view=all&status=${r.status}`}>{r.label}</Link> : <span className="text-kumo-subtle">{r.label}</span>}
                  </span>
                  <span className={`tabular-nums ${r.count ? "font-semibold" : "text-kumo-subtle"}`}>{formatNumber(r.count)}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-1.5 border-t border-kumo-hairline pt-3">
              <span className="text-base text-kumo-subtle">Needs action in</span>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-base">
                {pages.map(({ page, count }) => (
                  <li key={page.slug} className="flex items-center justify-between gap-3">
                    <Link href={`/${page.slug}`} className="min-w-0 truncate">
                      {page.label}
                    </Link>
                    <span className="tabular-nums">{formatNumber(count)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </>
        ) : (
          <p className="m-0 flex items-center gap-2 text-base text-kumo-subtle">
            <CheckCircleIcon size={16} className="text-kumo-success" aria-hidden="true" />
            Nothing is expired, expiring, or needs attention.
          </p>
        )}
        <span className="mt-auto pt-1 text-base">
          <Link href="/credentials?view=action">View credentials</Link>
        </span>
      </div>
    </LayerCard>
  );
}

function ByTypeCard({ data, className }: { data: OverviewResponse; className: string }) {
  const rows = TYPE_PAGES.map((page) => {
    const types = data.credentials.byType.filter((t) => page.types.includes(t.type));
    return {
      page,
      total: types.reduce((n, t) => n + t.total, 0),
      needsAction: types.reduce((n, t) => n + t.needsAction, 0),
      expiringNext30: types.reduce((n, t) => n + t.expiringNext30, 0),
      noExpiry: types.reduce((n, t) => n + t.noExpiry, 0),
    };
  });
  const cell = (n: number) => (n ? formatNumber(n) : <span className="text-kumo-subtle">0</span>);
  return (
    <LayerCard className={`${card} overflow-hidden p-0 ${className}`}>
      <div className="flex h-full flex-col">
        <div className="px-5 pt-4 pb-3">
          <CardHeader title="By type" />
        </div>
        <div className="min-w-0 overflow-x-auto">
          <Table>
            <Table.Header variant="compact">
              <Table.Row>
                <Table.Head>Type</Table.Head>
                <Table.Head className="text-right">Total</Table.Head>
                <Table.Head className="text-right">Need action</Table.Head>
                <Table.Head className="hidden text-right sm:table-cell">Next 30 days</Table.Head>
                <Table.Head className="hidden text-right sm:table-cell">No expiry</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {rows.map((r) => (
                <Table.Row key={r.page.slug}>
                  <Table.Cell>
                    <Link href={`/${r.page.slug}`}>{r.page.label}</Link>
                  </Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{cell(r.total)}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">
                    {r.needsAction ? <span className="font-semibold text-kumo-danger">{formatNumber(r.needsAction)}</span> : cell(0)}
                  </Table.Cell>
                  <Table.Cell className="hidden text-right tabular-nums sm:table-cell">{cell(r.expiringNext30)}</Table.Cell>
                  <Table.Cell className="hidden text-right tabular-nums sm:table-cell">{cell(r.noExpiry)}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      </div>
    </LayerCard>
  );
}

function NextToExpireCard({ data, className }: { data: OverviewResponse; className: string }) {
  const items = data.credentials.nextToExpire;
  return (
    <LayerCard className={`${card} px-5 py-4 ${className}`}>
      <div className="flex h-full flex-col gap-2">
        <CardHeader title="Next to expire" href={items.length ? "/credentials?view=all&sort=expires" : undefined} linkText="View all" />
        {items.length === 0 ? (
          <p className="m-0 py-2 text-base text-kumo-subtle">No monitored credential has an upcoming expiry date.</p>
        ) : (
          // Two columns at 1024px, where the card is full width; one column beside By type at 1280px.
          <ul className="m-0 grid list-none grid-cols-1 gap-x-8 p-0 lg:grid-cols-2 xl:grid-cols-1">
            {items.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 border-b border-kumo-hairline py-2.5 last:border-b-0 lg:[&:nth-last-child(2):nth-child(odd)]:border-b-0 xl:[&:nth-last-child(2):nth-child(odd)]:border-b">
                <div className="flex min-w-0 flex-col">
                  <Link href={`/credentials/${encodeURIComponent(c.id)}`} className="truncate">
                    {c.name}
                  </Link>
                  <span className="truncate text-base text-kumo-subtle">
                    {TYPE_LABEL[c.type]}
                    {c.scopeLabel ? ` · ${c.scopeLabel}` : ""}
                  </span>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {c.status !== "ok" && <CredentialStatusBadge status={c.status} />}
                  <span className="text-base text-kumo-subtle">
                    <RelativeTime iso={c.expiresAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </LayerCard>
  );
}

/** Notifications sent, with its chart in the same card. */
function NotificationsCard({ data, utc, className }: { data: OverviewResponse; utc: boolean; className: string }) {
  const a = data.activity;
  return (
    <LayerCard className={`${card} px-5 py-4 ${className}`}>
      <div className="flex h-full flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-base text-kumo-subtle">Notifications sent</span>
            <span className="font-heading text-2xl font-semibold tabular-nums sm:text-3xl">{formatNumber(a.messagesSent)}</span>
            <span className="text-base text-kumo-subtle">
              {joinParts([
                [a.alertDeliveriesSent, a.alertDeliveriesSent === 1 ? "alert delivered" : "alerts delivered"],
                [a.messagesFailed, "failed"],
              ]) || "No digests or webhooks sent"}
            </span>
          </div>
          <Link href="/alerts" className="shrink-0 text-base">
            Alert history
          </Link>
        </div>
        <div className="mt-auto">
          <BarChart
            series={a.series.map((s) => ({ at: s.at, values: [s.sent, s.failed] }))}
            layers={[
              { label: "Sent", fill: "fill-kumo-brand", swatch: "bg-kumo-brand" },
              { label: "Failed", fill: "fill-kumo-danger", swatch: "bg-kumo-danger" },
            ]}
            bucketMinutes={a.bucketMinutes}
            utc={utc}
            unit="Notifications"
            summary={`${plural(a.messagesSent, "notification")} sent and ${formatNumber(a.messagesFailed)} failed in this range.`}
            emptyText="No notifications in this range"
          />
        </div>
      </div>
    </LayerCard>
  );
}

/** API token requests, with the chart and the most used tokens in the same card. */
function UsageCard({ data, utc, className }: { data: OverviewResponse; utc: boolean; className: string }) {
  const u = data.usage;
  const partial = u.since !== null && Date.parse(u.since) > Date.parse(data.range.from);
  return (
    <LayerCard className={`${card} px-5 py-4 ${className}`}>
      <div className="flex h-full flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-base text-kumo-subtle">API token requests</span>
          <span className="font-heading text-2xl font-semibold tabular-nums sm:text-3xl">{u.available ? formatNumber(u.requests) : "—"}</span>
          <span className="text-base text-kumo-subtle">
            {u.available
              ? joinParts([
                  [u.tokensUsed, u.tokensUsed === 1 ? "token used" : "tokens used"],
                  [u.errors, "failed"],
                ]) || "No requests"
              : "Token usage comes from each account's audit logs. Add Account Settings Read to the account sources, then select Scan all now."}
          </span>
        </div>
        {u.available && (
          <>
            <BarChart
              series={u.series.map((s) => ({ at: s.at, values: [s.requests - s.errors, s.errors] }))}
              layers={[
                { label: "Succeeded", fill: "fill-kumo-brand", swatch: "bg-kumo-brand" },
                { label: "Failed", fill: "fill-kumo-danger", swatch: "bg-kumo-danger" },
              ]}
              bucketMinutes={u.bucketMinutes}
              utc={utc}
              unit="Requests"
              summary={`${plural(u.requests, "API request")} from ${plural(u.tokensUsed, "token")} in this range, ${formatNumber(u.errors)} failed.`}
              emptyText="No API requests in this range"
            />
            {partial && u.since && <p className="m-0 text-base text-kumo-subtle">Token usage is kept for 8 days, so this chart starts {formatDate(u.since)}.</p>}
            {u.topTokens.length > 0 && (
              <div className="mt-auto flex flex-col gap-1.5 border-t border-kumo-hairline pt-3">
                <span className="text-base text-kumo-subtle">Most used</span>
                <ol className="m-0 flex list-none flex-col gap-1 p-0">
                  {u.topTokens.map((t) => (
                    <li key={t.id} className="flex items-center justify-between gap-3 text-base">
                      <Link href={`/credentials/${encodeURIComponent(t.id)}`} className="min-w-0 truncate">
                        {t.name}
                      </Link>
                      <span className="shrink-0 tabular-nums text-kumo-subtle">{plural(t.requests, "request")}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
      </div>
    </LayerCard>
  );
}
