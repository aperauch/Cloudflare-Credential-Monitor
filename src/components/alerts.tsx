import { Collapsible } from "@cloudflare/kumo";
import { CheckCircleIcon, ClockIcon, XCircleIcon } from "@phosphor-icons/react";
import { MANAGED_CERT_TYPES } from "../../shared/credentials.ts";
import type { AlertSummary, CredentialType, Delivery } from "../api/types";

/** "7 days left", "Expired", "Leak reported", ... (spec 5.3 copy). */
export function alertLabel(alert: Pick<AlertSummary, "kind" | "thresholdDays" | "expiresAt">, type?: CredentialType): string {
  switch (alert.kind) {
    case "threshold":
      return alert.thresholdDays === 1 ? "1 day left" : `${alert.thresholdDays} days left`;
    case "expired":
      return "Expired";
    case "attention":
      // A certificate that was never issued has nothing to renew (decision 64).
      if (type && MANAGED_CERT_TYPES.has(type)) return alert.expiresAt === null ? "Never issued" : "Renewal failing";
      return "Leak reported";
    case "source_failing":
      return "Source failing";
  }
}

const DELIVERY_ICON = {
  sent: { Icon: CheckCircleIcon, className: "text-kumo-success", label: "Sent" },
  failed: { Icon: XCircleIcon, className: "text-kumo-danger", label: "Failed" },
  pending: { Icon: ClockIcon, className: "text-kumo-subtle", label: "Pending" },
} as const;

function DeliveryItems({ deliveries }: { deliveries: Delivery[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {deliveries.map((delivery) => {
        const { Icon, className, label } = DELIVERY_ICON[delivery.status];
        return (
          <li key={delivery.channelId} className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-start gap-1.5">
              <span className="flex h-lh items-center">
                <Icon size={16} className={className} aria-hidden="true" />
              </span>
              <span className="sr-only">{label}:</span>
              <span className="min-w-0 truncate">
                {delivery.channelName}
                {delivery.channelDeleted ? " (deleted)" : ""}
              </span>
            </span>
            {delivery.error && <span className="pl-5.5 text-kumo-danger">{delivery.error}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** One line per channel with its result, plus the error under a failed delivery (spec 5.3). */
export function DeliveryList({ deliveries, status, limit = 5 }: { deliveries: Delivery[]; status: AlertSummary["status"]; limit?: number }) {
  if (deliveries.length === 0) {
    // Skipped alerts were never meant to be sent; only a pending alert is waiting for a channel (spec 4.2).
    const text = status === "skipped" ? "Not sent" : status === "failed" ? "No channel was on" : "No channel is on";
    return <span className="text-kumo-subtle">{text}</span>;
  }
  if (deliveries.length <= limit) return <DeliveryItems deliveries={deliveries} />;
  const rest = deliveries.length - limit;
  return (
    <div className="flex flex-col gap-1">
      <DeliveryItems deliveries={deliveries.slice(0, limit)} />
      <Collapsible.Root>
        <Collapsible.DefaultTrigger>{`Show ${rest} more ${rest === 1 ? "channel" : "channels"}`}</Collapsible.DefaultTrigger>
        <Collapsible.DefaultPanel>
          <DeliveryItems deliveries={deliveries.slice(limit)} />
        </Collapsible.DefaultPanel>
      </Collapsible.Root>
    </div>
  );
}
