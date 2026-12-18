import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import {
  Banner,
  Button,
  Empty,
  InputGroup,
  LayerCard,
  Link,
  Pagination,
  Select,
  SkeletonLine,
  Table,
  useKumoToastManager,
} from "@cloudflare/kumo";
import { ArrowsClockwiseIcon, BellIcon, MagnifyingGlassIcon, WarningIcon, XIcon } from "@phosphor-icons/react";
import { TYPE_LABEL } from "../../shared/labels.ts";
import { ResourceListPage } from "../components/kumo/resource-list/resource-list";
import { useAlerts, useIsAdmin, useRetryDeliveries, useStatus } from "../api/queries";
import type { AlertRow } from "../api/types";
import { DeliveryList, alertLabel } from "../components/alerts";
import { ActionBanner } from "../components/ActionBanner";
import { ErrorBanner, SkeletonRows } from "../components/common";
import { AlertStatusBadge } from "../components/status";
import { formatAbsolute, formatNumber, formatTime } from "../lib/format";
import { useDelayed } from "../lib/use-delayed";
import { useDocumentTitle } from "../lib/use-document-title";
import { useIsDesktop } from "../lib/use-media-query";

const STATUS_ITEMS = [
  { value: "all", label: "All" },
  { value: "failed", label: "Failed" },
  { value: "partial", label: "Partly failed" },
  { value: "sent", label: "Sent" },
  { value: "pending", label: "Pending" },
  { value: "skipped", label: "Skipped" },
];

function skipText(alert: AlertRow): string | null {
  if (alert.skipReason === "superseded" && alert.supersededBy !== null) {
    if (alert.supersededBy === 0) return "Superseded by the expiry alert";
    return `Superseded by ${alert.supersededBy === 1 ? "1 day" : `${alert.supersededBy} days`} left`;
  }
  if (alert.skipReason === "renewed") return "Credential renewed before delivery";
  return null;
}

function SubjectCell({ alert, showAlert }: { alert: AlertRow; showAlert?: boolean }) {
  const s = alert.subject;
  const label = alertLabel(alert, s.kind === "credential" ? s.type : undefined);
  return (
    <div className="flex min-w-0 flex-col">
      {s.kind === "credential" ? (
        <>
          <Link href={`/credentials/${s.id}`} variant="plain" className="min-w-0 font-medium">
            <span className="truncate">{s.name}</span>
          </Link>
          <span className="truncate text-kumo-subtle">
            {TYPE_LABEL[s.type]} · {s.scopeLabel ?? ""}
          </span>
        </>
      ) : (
        <>
          <Link href="/sources" variant="plain" className="min-w-0 font-medium">
            <span className="truncate">Source: {s.label}</span>
          </Link>
          <span className="truncate text-kumo-subtle">Scanning source</span>
        </>
      )}
      {showAlert && <span className="text-kumo-subtle xl:hidden">{label}</span>}
    </div>
  );
}

function StatusCell({ alert }: { alert: AlertRow }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <AlertStatusBadge status={alert.status} />
      {alert.nextRetryAt && (alert.status === "failed" || alert.status === "partial") && (
        <span className="text-kumo-subtle">Retrying at {formatTime(alert.nextRetryAt)}</span>
      )}
    </div>
  );
}

export function AlertHistoryPage() {
  useDocumentTitle("Alert history");
  const [params, setParams] = useSearchParams();
  const isAdmin = useIsAdmin();
  const status = useStatus();
  const retry = useRetryDeliveries();
  const toasts = useKumoToastManager();
  const isDesktop = useIsDesktop();

  const filters = {
    status: params.get("status") ?? "all",
    channel: params.get("channel") ?? "",
    credential: params.get("credential") ?? "",
    q: params.get("q") ?? "",
    page: Math.max(1, Number(params.get("page") ?? "1") || 1),
  };
  const alerts = useAlerts(filters);
  const data = alerts.data;
  const showSkeleton = useDelayed(alerts.isPending);
  const [query, setQuery] = useState(filters.q);

  const update = (changes: Record<string, string | null>, resetPage = true) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
          if (!value || (key === "status" && value === "all")) next.delete(key);
          else next.set(key, value);
        }
        if (resetPage) next.delete("page");
        return next;
      },
      { replace: true },
    );

  useEffect(() => setQuery(filters.q), [filters.q]);
  useEffect(() => {
    if (query === filters.q) return;
    const id = window.setTimeout(() => update({ q: query }), 300);
    return () => window.clearTimeout(id);
    // `update` is recreated each render; the query value drives this effect.
  }, [query]);

  const failedCount = data?.failedCount ?? status.data?.failedAlerts ?? 0;
  const hasFilters = Boolean(filters.q || filters.channel || filters.credential || filters.status !== "all");
  const nextScan = status.data ? formatTime(status.data.nextScheduledAt) : "the next scan";

  const doRetry = () =>
    retry.mutate(undefined, {
      onSuccess: (result) =>
        toasts.add(
          result.failed
            ? { variant: "warning", title: `Retried ${result.attempted} deliveries: ${result.sent} sent, ${result.failed} failed. See the errors below.` }
            : { variant: "success", title: `Retried ${result.attempted} deliveries: ${result.sent} sent.` },
        ),
      onError: () => toasts.add({ variant: "error", title: "Couldn't retry deliveries. Try again." }),
    });

  const channelItems = [
    { value: "all", label: "All channels" },
    ...(data?.channels ?? []).map((c) => ({ value: c.id, label: c.deleted ? `${c.name} (deleted)` : c.name })),
  ];

  let body;
  if (alerts.isError) {
    body = <ErrorBanner title="Couldn't load alert history" error={alerts.error} detail="Alerts are still being sent. Try again in a moment." onRetry={() => void alerts.refetch()} />;
  } else if (data && data.total === 0 && !hasFilters) {
    body = (
      <Empty
        icon={<BellIcon size={48} className="text-kumo-inactive" />}
        title="No alerts yet"
        description="Alerts appear here when a credential crosses a threshold, expires, or needs attention."
        contents={<Link href="/notifications">View thresholds</Link>}
      />
    );
  } else if (data && data.total === 0) {
    body = (
      <Empty
        icon={<MagnifyingGlassIcon size={48} className="text-kumo-inactive" />}
        title="No alerts match your filters"
        contents={<Button onClick={() => update({ q: null, channel: null, credential: null, status: null })}>Clear filters</Button>}
      />
    );
  } else {
    const rows = data?.items ?? [];
    body = (
      <>
        <LayerCard className="hidden p-0 md:block">
          <Table layout="fixed">
            <colgroup>
              <col className="w-[184px]" />
              <col />
              <col className="hidden w-[128px] xl:table-column" />
              <col className="w-[260px] xl:w-[304px]" />
              <col className="w-[144px]" />
            </colgroup>
            <Table.Header variant="compact">
              <Table.Row>
                <Table.Head>Time</Table.Head>
                <Table.Head>Credential</Table.Head>
                <Table.Head className="hidden xl:table-cell">Alert</Table.Head>
                <Table.Head>Delivery</Table.Head>
                <Table.Head>Status</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {alerts.isPending ? (
                showSkeleton ? <SkeletonRows columns={5} /> : null
              ) : (
                rows.map((alert) => (
                  <Table.Row key={alert.id}>
                    <Table.Cell>{formatAbsolute(alert.createdAt)}</Table.Cell>
                    <Table.Cell>
                      <SubjectCell alert={alert} showAlert />
                    </Table.Cell>
                    <Table.Cell className="hidden xl:table-cell">
                      <div className="flex flex-col">
                        <span>{alertLabel(alert, alert.subject.kind === "credential" ? alert.subject.type : undefined)}</span>
                        {skipText(alert) && <span className="text-kumo-subtle">{skipText(alert)}</span>}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <DeliveryList deliveries={alert.deliveries} status={alert.status} />
                    </Table.Cell>
                    <Table.Cell>
                      <StatusCell alert={alert} />
                    </Table.Cell>
                  </Table.Row>
                ))
              )}
            </Table.Body>
          </Table>
        </LayerCard>
        <LayerCard className="p-0 md:hidden">
          <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
            {alerts.isPending &&
              Array.from({ length: 8 }, (_, n) => (
                <li key={n} className="flex min-w-0 flex-col gap-2 overflow-hidden px-4 py-3">
                  <SkeletonLine minWidth={16} maxWidth={24} />
                  <SkeletonLine minWidth={28} maxWidth={44} />
                  <SkeletonLine minWidth={20} maxWidth={36} />
                </li>
              ))}
            {rows.map((alert) => (
              <li key={alert.id} className="flex flex-col gap-1.5 px-4 py-3">
                <span className="flex items-center justify-between gap-2">
                  <AlertStatusBadge status={alert.status} />
                  <span className="text-kumo-subtle">{formatAbsolute(alert.createdAt)}</span>
                </span>
                <SubjectCell alert={alert} />
                <span>{alertLabel(alert, alert.subject.kind === "credential" ? alert.subject.type : undefined)}</span>
                <DeliveryList deliveries={alert.deliveries} status={alert.status} />
              </li>
            ))}
          </ul>
        </LayerCard>
        {data && (
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <p aria-live="polite" className="m-0 shrink-0 whitespace-nowrap text-base text-kumo-subtle">
              Showing {formatNumber((data.page - 1) * data.perPage + 1)}–{formatNumber(Math.min(data.page * data.perPage, data.total))} of{" "}
              {formatNumber(data.total)}
            </p>
            {data.total > data.perPage && (
              <Pagination
                page={data.page}
                setPage={(p) => update({ page: p === 1 ? null : String(p) }, false)}
                perPage={data.perPage}
                totalCount={data.total}
              >
                <Pagination.Controls controls={isDesktop ? "full" : "simple"} />
              </Pagination>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <ResourceListPage
      title="Alert history"
      description="Every alert the scanner sent, and whether each channel received it. Kept for 365 days."
    >
      <div className="flex flex-col gap-4">
        {failedCount > 0 && (
          <ActionBanner
            variant="alert"
            className="text-kumo-default"
            icon={<WarningIcon weight="fill" className="text-kumo-warning" />}
            title={failedCount === 1 ? "1 alert didn't reach every channel" : `${formatNumber(failedCount)} alerts didn't reach every channel`}
            description={`Failed deliveries retry at the next scan (${nextScan}) for up to 7 days. ${isAdmin ? "Fix the channel in Notifications, then retry now." : "Fix the channel in Notifications. Ask an admin to retry."}`}
            action={<Banner.Action variant="secondary" href="/notifications">View notification channels</Banner.Action>}
          />
        )}
        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
          <InputGroup className="w-full md:max-w-xs">
            <InputGroup.Addon>
              <MagnifyingGlassIcon />
            </InputGroup.Addon>
            <InputGroup.Input
              type="search"
              aria-label="Search alerts"
              placeholder="Search credential or source"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </InputGroup>
          <div className="flex gap-2">
            <Select
              aria-label="Status"
              className="min-w-0 flex-1 md:w-40 md:flex-none"
              value={filters.status}
              disabled={alerts.isPending}
              onValueChange={(value) => update({ status: String(value) })}
              items={STATUS_ITEMS}
            />
            <Select
              aria-label="Channel"
              className="min-w-0 flex-1 md:w-52 md:flex-none"
              value={filters.channel || "all"}
              disabled={alerts.isPending}
              onValueChange={(value) => update({ channel: value === "all" ? null : String(value) })}
              items={channelItems}
            />
          </div>
          {filters.credential && (
            <Button variant="secondary" aria-label="Clear credential filter" onClick={() => update({ credential: null })}>
              Credential: {data?.credential?.name ?? filters.credential}
              <XIcon size={14} aria-hidden="true" />
            </Button>
          )}
          {isAdmin && failedCount > 0 && (
            <Button variant="primary" icon={ArrowsClockwiseIcon} loading={retry.isPending} onClick={doRetry} className="w-full md:ml-auto md:w-auto">
              Retry failed deliveries
            </Button>
          )}
        </div>
        {body}
      </div>
    </ResourceListPage>
  );
}
