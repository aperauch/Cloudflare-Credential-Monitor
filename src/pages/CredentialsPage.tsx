import { useCallback, useEffect, useMemo } from "react";
import { useLocation, useSearchParams } from "react-router";
import { Button, Empty, LinkButton, Pagination, Select, SkeletonLine, Tabs } from "@cloudflare/kumo";
import { BellSlashIcon, MagnifyingGlassIcon, PlugsConnectedIcon, ScanIcon, ShieldCheckIcon } from "@phosphor-icons/react";
import { ResourceListPage } from "../components/kumo/resource-list/resource-list";
import { useCredentials, useStatus } from "../api/queries";
import type { CredentialRow } from "../api/types";
import { ErrorBanner } from "../components/common";
import { FreshnessLine } from "../components/FreshnessLine";
import { PageBanners } from "../components/PageBanners";
import { ScanNowButton, useScanNow } from "../components/ScanNow";
import { formatDate, formatNumber, formatRelative, plural } from "../lib/format";
import { useDelayed } from "../lib/use-delayed";
import { useIsDesktop } from "../lib/use-media-query";
import { rememberListUrl } from "../lib/list-url";
import { useDocumentTitle } from "../lib/use-document-title";
import { useNow } from "../lib/use-now";
import { CredentialFilters } from "./credentials/CredentialFilters";
import { CredentialsTable } from "./credentials/CredentialsTable";
import { VIEWS, inView, matchesFilters, sortRows, type Filters, type SortKey, type View } from "./credentials/filtering";
import { PAGE_DESCRIPTION, PAGE_EMPTY, TypePageNotice, columnsFor } from "./credentials/pageCopy";
import type { TypePage } from "../../shared/labels.ts";

const PER_PAGE = 50;
const csv = (value: string | null) => (value ? value.split(",").filter(Boolean) : []);

function describe(accountCount: number | undefined): string {
  const base = "API tokens, Access service tokens, and certificates";
  if (!accountCount) return `${base} across your Cloudflare accounts.`;
  if (accountCount === 1) return `${base} in 1 Cloudflare account.`;
  return `${base} across ${accountCount} Cloudflare accounts.`;
}

/** All credentials, or one type page (decision 42) when `page` is set. */
export function CredentialsPage({ page: typePage }: { page?: TypePage }) {
  useDocumentTitle(typePage?.label ?? "All credentials");
  const now = useNow();
  const status = useStatus();
  const credentials = useCredentials();
  const scanNow = useScanNow(typePage);
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  useEffect(() => rememberListUrl(location.pathname + location.search), [location.pathname, location.search]);

  const view = (VIEWS.some((v) => v.value === params.get("view")) ? params.get("view") : "action") as View;
  const filters: Filters = {
    q: params.get("q") ?? "",
    types: csv(params.get("type")),
    scopes: csv(params.get("scope")),
    statuses: view === "all" ? csv(params.get("status")) : [],
  };
  const sort = (params.get("sort") ?? "urgency") as SortKey;
  const direction = params.get("dir") === "desc" ? "desc" : "asc";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);

  const update = useCallback(
    (changes: Record<string, string | null>, resetPage = true) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value === null || value === "") next.delete(key);
            else next.set(key, value);
          }
          if (resetPage) next.delete("page");
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const allItems = credentials.data?.items ?? [];
  const items = useMemo(() => (typePage ? allItems.filter((row) => typePage.types.includes(row.type)) : allItems), [allItems, typePage]);
  const filtered = useMemo(
    () => items.filter((row) => matchesFilters(row, filters)),
    [items, filters.q, filters.types.join(), filters.scopes.join()],
  );
  const tabCounts = useMemo(() => {
    const count = (v: View) => filtered.filter((row) => inView(row, v, [])).length;
    return { action: count("action"), "no-expiry": count("no-expiry"), muted: count("muted"), all: filtered.length };
  }, [filtered]);
  const visible = useMemo(
    () => sortRows(filtered.filter((row) => inView(row, view, filters.statuses)), sort, direction),
    [filtered, view, filters.statuses, sort, direction],
  );
  const pageRows = visible.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const staleSince = useMemo(
    () => items.filter((r) => r.notRefreshed).map((r) => r.lastSeenAt).sort()[0] ?? null,
    [items],
  );

  const onSort = (key: SortKey) => {
    if (sort !== key) return update({ sort: key === "urgency" ? null : key, dir: null }, false);
    if (direction === "asc") return update({ dir: "desc" }, false);
    update({ sort: null, dir: null }, false);
  };
  const clearFilters = () => update({ q: null, type: null, scope: null, status: null });
  const setView = (value: string) => update({ view: value === "action" ? null : value, status: null });
  const hasFilters = Boolean(filters.q || filters.types.length || filters.scopes.length || filters.statuses.length);

  const statusData = status.data;
  const loading = credentials.isPending || status.isPending;
  const showSkeleton = useDelayed(loading);
  const isDesktop = useIsDesktop();
  const accountCount = statusData?.scopes.filter((s) => s.kind === "account").length;
  const neverSucceeded = statusData?.lastRun?.status === "failed" && !statusData.lastSuccessfulAt;

  let body;
  if (credentials.isError) {
    body = <ErrorBanner title="Couldn't load credentials" error={credentials.error} detail="Scans and alerts keep running on their own. Try again in a moment." onRetry={() => void credentials.refetch()} />;
  } else if (statusData && statusData.sourcesConfigured === 0) {
    body = (
      <Empty
        size="lg"
        icon={<PlugsConnectedIcon size={64} className="text-kumo-inactive" />}
        title="Connect a Cloudflare account to start"
        description="Add a read-only scanning token as a source. Then run a scan to see your credentials here."
        contents={<LinkButton href="/sources?add=1" variant="primary">Add source</LinkButton>}
      />
    );
  } else if (statusData && !statusData.lastRun && items.length === 0 && !loading) {
    body = (
      <Empty
        size="lg"
        icon={<ScanIcon size={64} className="text-kumo-inactive" />}
        title="No scan has run yet"
        description="Scans run every 6 hours. Run the first one now to see your credentials."
        contents={
          <Button variant="primary" loading={scanNow.running} onClick={scanNow.run}>
            {typePage ? "Scan now" : "Scan all now"}
          </Button>
        }
      />
    );
  } else if (neverSucceeded) {
    body = null;
  } else {
    body = (
      <>
        <div className="flex items-center gap-2">
          <div className="hidden min-w-0 flex-1 md:block">
            <Tabs
              variant="segmented"
              value={view}
              onValueChange={setView}
              tabs={VIEWS.map((v) => ({
                value: v.value,
                label: (
                  <span className="flex items-center gap-1.5">
                    {v.label}
                    {loading ? (
                      <SkeletonLine minWidth={16} maxWidth={24} />
                    ) : (
                      <>
                        <span aria-hidden="true" className="text-kumo-subtle">{formatNumber(tabCounts[v.value])}</span>
                        <span className="sr-only">, {formatNumber(tabCounts[v.value])} credentials</span>
                      </>
                    )}
                  </span>
                ),
              }))}
            />
          </div>
          <div className="min-w-0 flex-1 md:hidden">
            <Select
              aria-label="View"
              className="w-full"
              value={view}
              onValueChange={(value) => setView(String(value))}
              items={VIEWS.map((v) => ({ value: v.value, label: loading ? v.label : `${v.label} (${formatNumber(tabCounts[v.value])})` }))}
            />
          </div>
          <ScanNowButton page={typePage} label={typePage ? "Scan now" : "Scan all now"} className="shrink-0" />
        </div>

        <CredentialFilters
          types={typePage?.types}
          view={view}
          filters={filters}
          scopes={statusData?.scopes ?? []}
          onChange={(next) =>
            update({
              ...(next.q !== undefined ? { q: next.q } : {}),
              ...(next.types ? { type: next.types.join(",") } : {}),
              ...(next.scopes ? { scope: next.scopes.join(",") } : {}),
              ...(next.statuses ? { status: next.statuses.join(",") } : {}),
            })
          }
          onClear={clearFilters}
        />

        {!loading && visible.length === 0 ? (
          <EmptyView
            view={view}
            hasFilters={hasFilters}
            total={items.filter((row) => inView(row, view, [])).length}
            items={items}
            now={now}
            onClear={clearFilters}
            emptyText={typePage ? PAGE_EMPTY[typePage.slug] : undefined}
            pageNoun={typePage?.noun}
            allCount={tabCounts.all}
            mutedCount={tabCounts.muted}
          />
        ) : (
          <>
            <CredentialsTable
              available={columnsFor(typePage)}
              rows={pageRows}
              loading={showSkeleton || loading}
              sort={sort}
              direction={direction}
              onSort={onSort}
            />
            {!loading && (
              <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                <p aria-live="polite" className={`m-0 text-base text-kumo-subtle ${credentials.data?.truncated ? "" : "shrink-0 whitespace-nowrap"}`}>
                  Showing {formatNumber(Math.min((page - 1) * PER_PAGE + 1, visible.length))}–{formatNumber(Math.min(page * PER_PAGE, visible.length))} of{" "}
                  {formatNumber(visible.length)}
                  {credentials.data?.truncated &&
                    ". Showing the first 5,000 credentials. Use search or filters to narrow the list. Alerts still cover every credential."}
                </p>
                {visible.length > PER_PAGE && (
                  <Pagination
                    page={page}
                    setPage={(p) => update({ page: p === 1 ? null : String(p) }, false)}
                    perPage={PER_PAGE}
                    totalCount={visible.length}
                  >
                    <Pagination.Controls controls={isDesktop ? "full" : "simple"} />
                  </Pagination>
                )}
              </div>
            )}
          </>
        )}
      </>
    );
  }

  return (
    <ResourceListPage
      title={typePage?.label ?? "All credentials"}
      description={typePage ? PAGE_DESCRIPTION[typePage.slug] : describe(accountCount)}
    >
      <div className="flex flex-col gap-4">
        {statusData ? (
          <FreshnessLine status={statusData} page={typePage} />
        ) : status.isPending ? (
          <div className="w-80 max-w-full">
            <SkeletonLine minWidth={48} maxWidth={64} />
          </div>
        ) : null}
        {statusData && <PageBanners status={statusData} alertsOff staleSince={staleSince} />}
        {typePage && <TypePageNotice page={typePage} />}
        {body}
      </div>
    </ResourceListPage>
  );
}

function EmptyView({
  view,
  hasFilters,
  total,
  items,
  now,
  onClear,
  emptyText,
  pageNoun,
  allCount,
  mutedCount,
}: {
  view: View;
  hasFilters: boolean;
  total: number;
  items: CredentialRow[];
  now: number;
  onClear: () => void;
  emptyText?: string;
  pageNoun?: string;
  /** How many credentials the All tab has, and how many are muted (decision 66). */
  allCount: number;
  mutedCount: number;
}) {
  if (hasFilters) {
    return (
      <Empty
        icon={<MagnifyingGlassIcon size={48} className="text-kumo-inactive" />}
        title="No credentials match your filters"
        description={`Try a different search, or clear filters to see all ${formatNumber(total)} credentials in this view.`}
        contents={<Button onClick={onClear}>Clear filters</Button>}
      />
    );
  }
  // Nothing monitored at all on this page: the same view as an empty All tab, not "Nothing needs action".
  if (view === "all" || allCount === 0) {
    return (
      <Empty
        icon={<MagnifyingGlassIcon size={48} className="text-kumo-inactive" />}
        title={pageNoun ? `No ${pageNoun} found` : "The last scan found no credentials"}
        description={emptyText ?? "Check that each source's token has the permissions listed in Add source."}
        contents={<LinkButton href="/sources">View sources</LinkButton>}
      />
    );
  }
  if (view === "no-expiry") {
    return (
      <Empty
        icon={<ShieldCheckIcon size={48} className="text-kumo-inactive" />}
        title="Every credential has an expiry date"
        description="Credentials without an expiry would show up here for review."
      />
    );
  }
  if (view === "muted") {
    return (
      <Empty
        icon={<BellSlashIcon size={48} className="text-kumo-inactive" />}
        title="No muted credentials"
        description="Muted credentials don't send alerts. Admins can mute a credential from its detail page."
      />
    );
  }
  const next = items
    .flatMap((r) => (r.expiresAt && Date.parse(r.expiresAt) > now ? [{ name: r.name, expiresAt: r.expiresAt }] : []))
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))[0];
  // Decision 66: say how many are monitored, so an empty tab doesn't read as "no credentials".
  const nouns = pageNoun ?? "credentials";
  const monitored = `${plural(allCount, nouns.replace(/s$/, ""), nouns)} ${allCount === 1 ? "is" : "are"} monitored`;
  const fine =
    allCount === 1 && !mutedCount
      ? "and it isn't expired, failing, or inside an alert threshold."
      : "and none is expired, failing, or inside an alert threshold.";
  return (
    <Empty
      icon={<ShieldCheckIcon size={48} className="text-kumo-inactive" />}
      title="Nothing needs action"
      description={
        (mutedCount
          ? `${monitored}. Apart from ${formatNumber(mutedCount)} muted, none is expired, failing, or inside an alert threshold.`
          : `${monitored}, ${fine}`) +
        (next ? ` Next to expire: ${next.name}, ${formatRelative(next.expiresAt, now)} (${formatDate(next.expiresAt)}).` : "")
      }
      contents={
        allCount > 0 && (
          <LinkButton href="?view=all" variant="secondary">
            {`View all ${formatNumber(allCount)}`}
          </LinkButton>
        )
      }
    />
  );
}
