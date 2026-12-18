import type { MouseEvent } from "react";
import { useNavigate } from "react-router";
import { Button, DropdownMenu, LayerCard, Link, LinkButton, SkeletonLine, Table, Text, Tooltip } from "@cloudflare/kumo";
import { ArrowSquareOutIcon, CaretRightIcon, GearSixIcon, InfinityIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { DAY_MS, MANAGED_CERT_TYPES, isCertificate } from "../../../shared/credentials.ts";
import { TYPE_LABEL } from "../../../shared/labels.ts";
import { NETWORK_LABEL } from "../../../shared/network.ts";
import type { CredentialRow } from "../../api/types";
import { RelativeTime } from "../../components/RelativeTime";
import { RouterLink } from "../../components/RouterLink";
import { SkeletonRows, SortHead, type SortDirection } from "../../components/common";
import { Sparkline, formatCompact } from "../../components/Sparkline";
import { Breakable } from "../../components/Breakable";
import { CredentialStatusBadge, MutedBadge, NotRefreshedBadge, ScannerTokenBadge } from "../../components/status";
import { formatAbsolute, formatDate, formatNumber, notIssuedLabel, truncateMiddle } from "../../lib/format";
import { useNow } from "../../lib/use-now";
import { OPTIONAL_COLUMNS, minWidthClass, useColumns, type OptionalColumn } from "./columns";
import type { SortKey } from "./filtering";

const displayName = (row: CredentialRow) => row.name ?? "Unnamed token";

function Flags({ row }: { row: CredentialRow }) {
  if (!row.muted && !row.notRefreshed && !row.isScannerToken) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {row.muted && <MutedBadge />}
      {row.notRefreshed && <NotRefreshedBadge />}
      {row.isScannerToken && <ScannerTokenBadge />}
    </span>
  );
}

function StatusCell({ row }: { row: CredentialRow }) {
  if (!row.statusReason) return <CredentialStatusBadge status={row.status} />;
  return (
    <Tooltip content={row.statusReason} render={<span className="inline-flex" />}>
      <CredentialStatusBadge status={row.status} />
    </Tooltip>
  );
}

function Expires({ row }: { row: CredentialRow }) {
  const now = useNow();
  if (!row.expiresAt && MANAGED_CERT_TYPES.has(row.type)) {
    // Decision 64: say why there's no date, such as "Validation timed out" or what covers its hostnames instead.
    return (
      <span className="flex flex-col">
        <span>{notIssuedLabel(row.status)}</span>
        {row.status !== "renewing" && row.statusReason && (
          // Breaks at the dots of "*.example.com" instead of mid-word in the narrow column.
          <span className="text-kumo-subtle break-words">
            <Breakable text={row.statusReason} />
          </span>
        )}
      </span>
    );
  }
  if (!row.expiresAt) {
    return (
      <span className="flex items-center gap-1.5 text-kumo-subtle">
        <InfinityIcon size={16} aria-hidden="true" />
        No expiry
      </span>
    );
  }
  const urgent = Date.parse(row.expiresAt) - now <= 7 * DAY_MS;
  return (
    <span className="flex flex-col">
      <span className={urgent ? "flex items-center gap-1 text-kumo-danger" : ""}>
        {urgent && <WarningCircleIcon size={16} aria-hidden="true" />}
        <RelativeTime iso={row.expiresAt} />
      </span>
      <span className="text-kumo-subtle">{formatDate(row.expiresAt)}</span>
    </span>
  );
}

const NotApplicable = () => (
  <span className="text-kumo-subtle">
    <span aria-hidden="true">—</span>
    <span className="sr-only">Not applicable</span>
  </span>
);

/** "Cloudflare Worker" or the source IP of the last request seen in the audit logs, plus "+2 IPs". */
function UsageOrigin({ row }: { row: CredentialRow }) {
  const last = row.usage?.last;
  if (!last) return null;
  const where = last.network === "worker" ? NETWORK_LABEL.worker : (last.ip ?? "Unknown IP");
  const others = (row.usage?.ipCount ?? 0) - 1;
  const details = [
    `Last request in the audit logs: ${formatAbsolute(last.at)}`,
    last.ip ? `From ${last.ip}${last.network ? ` (${NETWORK_LABEL[last.network]})` : ""}` : null,
    last.client ?? "No user agent",
    last.rayId ? `Ray ID ${last.rayId}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Tooltip content={details} render={<span className="flex min-w-0 gap-1 text-kumo-subtle" />}>
      <span className="min-w-0 truncate">{where}</span>
      {others > 0 && <span className="shrink-0">+{others} {others === 1 ? "IP" : "IPs"}</span>}
    </Tooltip>
  );
}

function LastUsed({ row }: { row: CredentialRow }) {
  if (!row.lastUsedApplicable) return <NotApplicable />;
  if (!row.lastUsedAt) return <span className="whitespace-nowrap text-kumo-subtle">No recorded use</span>;
  return (
    <span className="flex min-w-0 flex-col">
      <RelativeTime iso={row.lastUsedAt} />
      <UsageOrigin row={row} />
    </span>
  );
}

function Usage({ row }: { row: CredentialRow }) {
  const usage = row.usage;
  if (!usage) return <NotApplicable />;
  const label = `${formatNumber(usage.requests)} ${usage.requests === 1 ? "request" : "requests"} in the last 7 days${
    usage.ipCount ? ` from ${usage.ipCount} ${usage.ipCount === 1 ? "IP address" : "IP addresses"}` : ""
  }`;
  return (
    <Tooltip content={label} render={<span className="flex items-center gap-2" />}>
      <Sparkline values={usage.series} />
      <span aria-hidden="true" className={usage.requests ? "" : "text-kumo-subtle"}>
        {formatCompact(usage.requests)}
      </span>
      <span className="sr-only">{label}</span>
    </Tooltip>
  );
}

function Permissions({ row }: { row: CredentialRow }) {
  if (!row.permissions) return <NotApplicable />;
  const { names, total } = row.permissions;
  if (total === 0) return <span className="text-kumo-subtle">None</span>;
  return (
    <span className="flex min-w-0 gap-1.5">
      <span className="min-w-0 truncate">{names.join(", ")}</span>
      {total > names.length && <span className="shrink-0 text-kumo-subtle">+{formatNumber(total - names.length)}</span>}
    </span>
  );
}

const dateCell = (iso: string | null) => (iso ? <RelativeTime iso={iso} /> : <NotApplicable />);

const scopeLabel = (row: CredentialRow) => row.scope.label ?? `${row.scope.id.slice(0, 6)}…${row.scope.id.slice(-4)}`;

function Identifier({ row }: { row: CredentialRow }) {
  if (isCertificate(row.type)) {
    return (
      <Text variant="secondary" truncate>
        {row.identifier ?? row.cloudflareId}
      </Text>
    );
  }
  // Tokens without a prefix (created before Cloudflare added them) show their ID, shortened in the middle (spec 4.1).
  const value = row.identifier ?? row.cloudflareId;
  return <Text variant="mono-secondary">{row.type === "service_token" || !row.identifier ? truncateMiddle(value) : value}</Text>;
}

function OptionalCell({ column, row }: { column: OptionalColumn; row: CredentialRow }) {
  switch (column) {
    case "scope":
      return (
        <div className="flex min-w-0 flex-col">
          <Tooltip content={scopeLabel(row)} render={<span className="truncate" />}>
            {scopeLabel(row)}
          </Tooltip>
          {row.zoneName && <span className="truncate text-kumo-subtle">{row.zoneName}</span>}
        </div>
      );
    case "lastUsed":
      return <LastUsed row={row} />;
    case "usage":
      return <Usage row={row} />;
    case "permissions":
      return <Permissions row={row} />;
    case "created":
      return dateCell(row.createdAt);
    case "modified":
      return row.type === "account_token" || row.type === "user_token" ? dateCell(row.modifiedAt) : <NotApplicable />;
    case "createdBy":
      return row.owner ? <span className="block truncate">{row.owner}</span> : <NotApplicable />;
  }
}

function ColumnMenu({
  columns,
  available,
  onChange,
}: {
  columns: OptionalColumn[];
  available?: OptionalColumn[];
  onChange: (next: OptionalColumn[]) => void;
}) {
  const options = OPTIONAL_COLUMNS.filter((c) => !available || available.includes(c.key));
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger render={<Button variant="ghost" shape="square" size="sm" icon={GearSixIcon} aria-label="Choose columns" />} />
      <DropdownMenu.Content align="end" className="min-w-52">
        <DropdownMenu.Group>
          <DropdownMenu.Label>Columns</DropdownMenu.Label>
          {options.map((c) => (
            <DropdownMenu.CheckboxItem
              key={c.key}
              checked={columns.includes(c.key)}
              closeOnClick={false}
              onCheckedChange={(checked) =>
                onChange(options.map((o) => o.key).filter((k) => (k === c.key ? checked : columns.includes(k))))
              }
            >
              {c.label}
            </DropdownMenu.CheckboxItem>
          ))}
        </DropdownMenu.Group>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

interface TableProps {
  /** Columns that apply on this page; certificate pages leave out token-only columns. */
  available?: OptionalColumn[];
  rows: CredentialRow[];
  loading: boolean;
  sort: SortKey;
  direction: SortDirection;
  onSort: (key: SortKey) => void;
}

export function CredentialsTable({ available, rows, loading, sort, direction, onSort }: TableProps) {
  const navigate = useNavigate();
  const [savedColumns, setColumns] = useColumns();
  const columns = available ? savedColumns.filter((c) => available.includes(c)) : savedColumns;
  const chosen = OPTIONAL_COLUMNS.filter((c) => columns.includes(c.key));
  // Scope stays before Expires (spec 5.1); the rest follow it.
  const before = chosen.filter((c) => c.key === "scope");
  const after = chosen.filter((c) => c.key !== "scope");
  const head = (key: SortKey, label: string, className?: string) => (
    <SortHead key={key} label={label} active={sort === key} direction={direction} onSort={() => onSort(key)} className={className} />
  );

  const optionalHead = (c: (typeof OPTIONAL_COLUMNS)[number]) =>
    c.sort ? (
      head(c.sort, c.label, "hidden xl:table-cell")
    ) : (
      <Table.Head key={c.key} className="hidden xl:table-cell">
        {c.label}
      </Table.Head>
    );
  const optionalCell = (column: OptionalColumn, row: CredentialRow) => (
    <Table.Cell key={column} className="hidden xl:table-cell">
      <OptionalCell column={column} row={row} />
    </Table.Cell>
  );

  const onRowClick = (event: MouseEvent, row: CredentialRow) => {
    if ((event.target as HTMLElement).closest("a, button")) return;
    navigate(`/credentials/${row.id}`);
  };

  return (
    <>
      {/* Desktop and tablet: table. Optional columns show at 1280px and wider; below that, Scope moves under the name (spec 5.1). */}
      <LayerCard className="hidden overflow-x-auto p-0 md:block">
        <Table layout="fixed" className={minWidthClass(columns)}>
          <colgroup>
            <col className="w-[152px]" />
            <col />
            {before.map((c) => (
              <col key={c.key} className={`hidden xl:table-column ${c.colClass}`} />
            ))}
            <col className="w-[168px]" />
            {after.map((c) => (
              <col key={c.key} className={`hidden xl:table-column ${c.colClass}`} />
            ))}
            <col className="w-[56px]" />
          </colgroup>
          <Table.Header variant="compact">
            <Table.Row>
              {head("urgency", "Status")}
              {head("name", "Name")}
              {before.map(optionalHead)}
              {head("expires", "Expires")}
              {after.map(optionalHead)}
              <Table.Head>
                <span className="hidden xl:inline">
                  <ColumnMenu
                    columns={columns}
                    available={available}
                    // Keep choices for columns this page doesn't offer, so other pages keep them.
                    onChange={(next) => setColumns([...next, ...savedColumns.filter((c) => available && !available.includes(c))])}
                  />
                </span>
                <span className="sr-only xl:hidden">Actions</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {loading ? (
              <SkeletonRows
                columns={4 + chosen.length}
                // Same order as the columns: status, name, [scope], expires, [others], actions. Optional ones are xl only.
                cellClass={(c) => (c >= 2 && c < 2 + before.length) || (c >= 3 + before.length && c < 3 + chosen.length) ? "hidden xl:table-cell" : undefined}
              />
            ) : (
              rows.map((row) => (
                <Table.Row key={row.id} onClick={(e) => onRowClick(e, row)} className="cursor-pointer hover:bg-kumo-tint">
                  <Table.Cell>
                    <StatusCell row={row} />
                  </Table.Cell>
                  <Table.Cell>
                    <div className="flex min-w-0 flex-col">
                      <div className="flex min-w-0 items-center gap-2">
                        <Tooltip
                          content={displayName(row)}
                          render={<Link href={`/credentials/${row.id}`} variant="plain" className="min-w-0 font-medium" />}
                        >
                          <span className="truncate">{displayName(row)}</span>
                        </Tooltip>
                        <Flags row={row} />
                      </div>
                      <span className="flex min-w-0 gap-1 text-kumo-subtle">
                        <span className="shrink-0">{TYPE_LABEL[row.type]} ·</span>
                        <span className="hidden min-w-0 truncate xl:inline">
                          <Identifier row={row} />
                        </span>
                        <span className="min-w-0 truncate xl:hidden">
                          {scopeLabel(row)}
                          {row.zoneName ? ` · ${row.zoneName}` : ""}
                        </span>
                      </span>
                    </div>
                  </Table.Cell>
                  {before.map((c) => optionalCell(c.key, row))}
                  <Table.Cell>
                    <Expires row={row} />
                  </Table.Cell>
                  {after.map((c) => optionalCell(c.key, row))}
                  <Table.Cell>
                    <Tooltip
                      content="Open in Cloudflare"
                      render={
                        <LinkButton
                          href={row.cloudflareUrl}
                          external
                          variant="ghost"
                          shape="square"
                          size="sm"
                          icon={ArrowSquareOutIcon}
                          aria-label={`Open ${displayName(row)} in the Cloudflare dashboard (opens in a new tab)`}
                        />
                      }
                    />
                  </Table.Cell>
                </Table.Row>
              ))
            )}
          </Table.Body>
        </Table>
      </LayerCard>

      {/* Mobile: one link per credential (spec 5.1 mobile differences). */}
      <LayerCard className="p-0 md:hidden">
        <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
          {loading
            ? Array.from({ length: 8 }, (_, i) => (
                <li key={i} className="flex flex-col gap-2 px-4 py-3">
                  <SkeletonLine minWidth={16} maxWidth={24} />
                  <SkeletonLine minWidth={32} maxWidth={48} />
                  <SkeletonLine minWidth={24} maxWidth={40} />
                </li>
              ))
            : rows.map((row) => (
                <li key={row.id}>
                  <RouterLink
                    href={`/credentials/${row.id}`}
                    className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-kumo-default no-underline outline-none hover:bg-kumo-tint focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-kumo-brand"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex min-w-0 items-center justify-between gap-2">
                        <span className="flex min-w-0 flex-wrap items-center gap-1">
                          <CredentialStatusBadge status={row.status} />
                          {row.muted && <MutedBadge />}
                          {row.notRefreshed && <NotRefreshedBadge />}
                        </span>
                        <span className="shrink-0 text-kumo-subtle">
                          {row.expiresAt ? <RelativeTime iso={row.expiresAt} /> : MANAGED_CERT_TYPES.has(row.type) ? notIssuedLabel(row.status) : "No expiry"}
                        </span>
                      </span>
                      <span className="truncate font-medium">{displayName(row)}</span>
                      <span className="truncate text-kumo-subtle">
                        {TYPE_LABEL[row.type]} · {scopeLabel(row)}
                      </span>
                      {/* Decision 64: why there's no date ("Validation timed out", or what covers it). */}
                      {!row.expiresAt && MANAGED_CERT_TYPES.has(row.type) && row.status !== "renewing" && row.statusReason && (
                        <span className="text-kumo-subtle break-words">
                          <Breakable text={row.statusReason} />
                        </span>
                      )}
                      <span className="truncate text-kumo-subtle">
                        {row.zoneName ??
                          (row.lastUsedApplicable ? (
                            row.lastUsedAt ? (
                              <>
                                Last used <RelativeTime iso={row.lastUsedAt} />
                                {row.usage ? ` · ${formatCompact(row.usage.requests)} requests in 7 days` : ""}
                              </>
                            ) : (
                              "No recorded use"
                            )
                          ) : null)}
                      </span>
                    </span>
                    <CaretRightIcon size={16} className="shrink-0 text-kumo-subtle" aria-hidden="true" />
                  </RouterLink>
                </li>
              ))}
        </ul>
      </LayerCard>
    </>
  );
}
