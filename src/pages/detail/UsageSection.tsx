import { Badge, Banner, Empty, InlineCopyText, LayerCard, Table, Text, Tooltip } from "@cloudflare/kumo";
import { CheckCircleIcon, ChartBarIcon, InfoIcon, XCircleIcon } from "@phosphor-icons/react";
import { NETWORK_LABEL, type Network } from "../../../shared/network.ts";
import type { UsageDetail } from "../../api/types";
import { RelativeTime } from "../../components/RelativeTime";
import { formatAbsolute, formatNumber } from "../../lib/format";

const dayLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const hourLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric" });

function NetworkBadge({ network }: { network: Network | null }) {
  if (!network) return <span className="text-kumo-subtle">Unknown</span>;
  const variant = network === "worker" ? "info" : network === "cloudflare" ? "neutral" : "outline";
  return <Badge variant={variant}>{NETWORK_LABEL[network]}</Badge>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/** Hourly requests over 7 days (failed requests in the danger color), like the dashboard's rule impact chart. */
function UsageChart({ usage }: { usage: UsageDetail }) {
  const width = 840;
  const height = 120;
  const max = Math.max(...usage.hourly.map((h) => h.requests), 1);
  const barWidth = width / usage.hourly.length;
  const days = Array.from({ length: 7 }, (_, d) => {
    const slice = usage.hourly.slice(d * 24, d * 24 + 24);
    return {
      label: slice[0] ? dayLabel.format(new Date(slice[0].hour)) : "",
      requests: slice.reduce((n, h) => n + h.requests, 0),
      errors: slice.reduce((n, h) => n + h.errors, 0),
    };
  });
  return (
    <figure className="relative m-0 flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-kumo-subtle">
        <span aria-hidden="true">Peak: {plural(max, "request")} in an hour</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${plural(usage.requests, "request")} in the last 7 days, ${plural(usage.errors, "failed request")}. Daily totals follow in a table.`}
        className="h-32 w-full"
      >
        <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} className="stroke-kumo-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <line x1={0} x2={width} y1={0.5} y2={0.5} className="stroke-kumo-hairline" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        {usage.hourly.map((h, i) => {
          if (h.requests === 0) return null;
          const total = (h.requests / max) * (height - 4);
          const failed = (h.errors / max) * (height - 4);
          const x = i * barWidth + 0.5;
          return (
            <g key={h.hour}>
              <title>{`${hourLabel.format(new Date(h.hour))}: ${plural(h.requests, "request")}${h.errors ? `, ${formatNumber(h.errors)} failed` : ""}`}</title>
              <rect x={x} y={height - total} width={Math.max(barWidth - 1, 1)} height={total - failed} className="fill-kumo-brand" />
              {failed > 0 && <rect x={x} y={height - failed} width={Math.max(barWidth - 1, 1)} height={failed} className="fill-kumo-danger" />}
            </g>
          );
        })}
      </svg>
      <div aria-hidden="true" className="grid grid-cols-7 text-kumo-subtle">
        {days.map((d, i) => (
          // Every other label on narrow screens, keeping its grid cell so the rest stay aligned.
          <span key={d.label} className={i % 2 ? "invisible sm:visible" : undefined}>
            {d.label}
          </span>
        ))}
      </div>
      <figcaption className="sr-only">
        <table>
          <caption>Requests per day</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Requests</th>
              <th scope="col">Failed</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.label}>
                <td>{d.label}</td>
                <td>{d.requests}</td>
                <td>{d.errors}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}

function StatusCode({ status }: { status: number | null }) {
  if (status === null) return <span className="text-kumo-subtle">—</span>;
  const failed = status >= 400;
  const Icon = failed ? XCircleIcon : CheckCircleIcon;
  return (
    <span className={`flex items-center gap-1 ${failed ? "text-kumo-danger" : ""}`}>
      <Icon size={16} aria-hidden="true" className={failed ? undefined : "text-kumo-success"} />
      {status}
    </span>
  );
}

export function UsageSection({ usage }: { usage: UsageDetail }) {
  const heading = (
    <div className="flex flex-col gap-1">
      <Text as="h2" variant="heading">
        Usage
      </Text>
      {usage.window && (
        <p className="m-0 text-base text-kumo-subtle">
          Last 7 days, from the account audit logs. Updated at each scan, through {formatAbsolute(usage.window.end)}.
        </p>
      )}
    </div>
  );

  if (!usage.available) {
    return (
      <section className="flex flex-col gap-3">
        {heading}
        <Banner variant="secondary" icon={<InfoIcon weight="fill" />} title="Usage isn't available" description={usage.reason ?? undefined} />
      </section>
    );
  }

  if (usage.requests === 0) {
    return (
      <section className="flex flex-col gap-3">
        {heading}
        <Empty size="sm" icon={<ChartBarIcon size={32} className="text-kumo-inactive" />} title="No API requests with this token in the last 7 days" />
      </section>
    );
  }

  const clientText = usage.clients
    .slice(0, 3)
    .map((c) => `${c.client ?? "No user agent"} (${formatNumber(c.requests)})`)
    .join(", ");

  return (
    <section className="flex flex-col gap-4">
      {heading}
      <LayerCard className="px-5 py-4">
        <div className="flex flex-col gap-4">
          <p className="m-0 text-base">
            {plural(usage.requests, "request")} from {plural(usage.ips.length, "IP address", "IP addresses")}
            {usage.errors > 0 && <span className="text-kumo-danger"> · {plural(usage.errors, "failed request")}</span>}
            {clientText && <span className="text-kumo-subtle"> · Clients: {clientText}{usage.clients.length > 3 ? `, and ${usage.clients.length - 3} more` : ""}</span>}
          </p>
          <UsageChart usage={usage} />
        </div>
      </LayerCard>

      <div className="flex flex-col gap-1.5">
        <Text as="h3" variant="heading">
          IP addresses
        </Text>
        <LayerCard className="hidden p-0 md:block">
          <Table layout="fixed">
            <colgroup>
              <col className="w-[30%]" />
              <col className="w-[18%]" />
              <col />
              <col className="w-[120px]" />
              <col className="w-[140px]" />
            </colgroup>
            <Table.Header variant="compact">
              <Table.Row>
                <Table.Head>IP address</Table.Head>
                <Table.Head>Network</Table.Head>
                <Table.Head>Client</Table.Head>
                <Table.Head>Requests</Table.Head>
                <Table.Head>Last seen</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {usage.ips.map((ip) => (
                <Table.Row key={ip.ip}>
                  <Table.Cell>
                    <InlineCopyText value={ip.ip} variant="mono-secondary">
                      {ip.ip || "Unknown"}
                    </InlineCopyText>
                  </Table.Cell>
                  <Table.Cell>
                    <NetworkBadge network={ip.network} />
                  </Table.Cell>
                  <Table.Cell>
                    <span className={`block truncate ${ip.client ? "" : "text-kumo-subtle"}`}>{ip.client ?? "No user agent"}</span>
                  </Table.Cell>
                  <Table.Cell>
                    {formatNumber(ip.requests)}
                    {ip.errors > 0 && <span className="text-kumo-danger"> ({formatNumber(ip.errors)} failed)</span>}
                  </Table.Cell>
                  <Table.Cell>
                    <RelativeTime iso={ip.lastAt} />
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </LayerCard>
        <LayerCard className="p-0 md:hidden">
          <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
            {usage.ips.map((ip) => (
              <li key={ip.ip} className="flex flex-col items-start gap-1 px-4 py-3">
                <InlineCopyText value={ip.ip} variant="mono-secondary">
                  {ip.ip || "Unknown"}
                </InlineCopyText>
                <span className="flex flex-wrap items-center gap-2">
                  <NetworkBadge network={ip.network} />
                  <span className="text-kumo-subtle">{ip.client ?? "No user agent"}</span>
                </span>
                <span className="text-kumo-subtle">
                  {plural(ip.requests, "request")} · last <RelativeTime iso={ip.lastAt} />
                </span>
              </li>
            ))}
          </ul>
        </LayerCard>
      </div>

      <div className="flex flex-col gap-1.5">
        <Text as="h3" variant="heading">
          Recent requests
        </Text>
        <LayerCard className="hidden p-0 md:block">
          <Table layout="fixed">
            <colgroup>
              <col className="w-[224px]" />
              <col />
              <col className="w-[88px]" />
              <col className="w-[200px]" />
              <col className="w-[176px]" />
            </colgroup>
            <Table.Header variant="compact">
              <Table.Row>
                <Table.Head>Time</Table.Head>
                <Table.Head>Request</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head>Source</Table.Head>
                <Table.Head>Ray ID</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {usage.recent.map((r, i) => (
                <Table.Row key={`${r.at}-${i}`}>
                  <Table.Cell>{formatAbsolute(r.at)}</Table.Cell>
                  <Table.Cell>
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate">{r.action ?? "API request"}</span>
                      <Tooltip content={`${r.method ?? ""} ${r.path ?? ""}`.trim()} render={<span className="min-w-0 truncate" />}>
                        <Text variant="mono-secondary">
                          {r.method} {r.path}
                        </Text>
                      </Tooltip>
                    </div>
                  </Table.Cell>
                  <Table.Cell>
                    <StatusCode status={r.status} />
                  </Table.Cell>
                  <Table.Cell>
                    <div className="flex min-w-0 flex-col">
                      <Tooltip content={r.ip ?? "Unknown IP"} render={<span className="truncate" />}>
                        {r.network === "worker" ? NETWORK_LABEL.worker : (r.ip ?? "Unknown")}
                      </Tooltip>
                      <span className="truncate text-kumo-subtle">{r.client ?? "No user agent"}</span>
                    </div>
                  </Table.Cell>
                  <Table.Cell>
                    {r.rayId ? (
                      <InlineCopyText value={r.rayId} variant="mono-secondary">
                        {r.rayId}
                      </InlineCopyText>
                    ) : (
                      <span className="text-kumo-subtle">—</span>
                    )}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </LayerCard>
        <LayerCard className="p-0 md:hidden">
          <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
            {usage.recent.map((r, i) => (
              <li key={`${r.at}-${i}`} className="flex flex-col items-start gap-1 px-4 py-3">
                <span className="flex w-full items-center justify-between gap-2">
                  <StatusCode status={r.status} />
                  <span className="text-kumo-subtle">{formatAbsolute(r.at)}</span>
                </span>
                <span>{r.action ?? "API request"}</span>
                <span className="max-w-full truncate">
                  <Text variant="mono-secondary">
                    {r.method} {r.path}
                  </Text>
                </span>
                <span className="text-kumo-subtle">
                  {r.network === "worker" ? NETWORK_LABEL.worker : (r.ip ?? "Unknown")} · {r.client ?? "No user agent"}
                </span>
                {r.rayId && (
                  <InlineCopyText value={r.rayId} variant="mono-secondary">
                    {r.rayId}
                  </InlineCopyText>
                )}
              </li>
            ))}
          </ul>
        </LayerCard>
        <p className="m-0 text-base text-kumo-subtle">Up to the 25 most recent requests. Search a Ray ID in Cloudflare's audit logs for the full record.</p>
      </div>
    </section>
  );
}
