import { Loader } from "@cloudflare/kumo";
import { useIsMutating } from "@tanstack/react-query";
import type { TypePage } from "../../shared/labels.ts";
import { scanMutationKey } from "../api/queries";
import { CheckCircleIcon, WarningIcon, XCircleIcon } from "@phosphor-icons/react";
import type { StatusResponse } from "../api/types";
import { formatTime } from "../lib/format";
import { RelativeTime } from "./RelativeTime";

/**
 * "Last scanned 1 hour ago · Next scan at 7:00 PM EST" (spec 5.1 and 5.4). On a type page (decision 45) it uses
 * the latest scan that covered the page, and shows a scan in progress if it's a full scan or the page's own.
 */
export function FreshnessLine({ status: base, page, showSchedule = false }: { status: StatusResponse; page?: TypePage; showSchedule?: boolean }) {
  // A manual scan counts as running from the moment it's requested, before /api/status reports it.
  const requested = useIsMutating({ mutationKey: scanMutationKey(page?.slug ?? null) }) > 0;
  const running = base.running && (base.running.scope === null || base.running.scope === page?.slug) ? base.running : null;
  const status = { ...base, running, lastRun: page ? (base.pageRuns?.[page.slug] ?? null) : base.lastRun };
  const next = ` · Next scan at ${formatTime(status.nextScheduledAt)}${showSchedule ? " · Every 6 hours" : ""}`;
  let icon = <CheckCircleIcon size={16} className="text-kumo-success" aria-hidden="true" />;
  let tone = "text-kumo-subtle";
  let content;

  if (status.running || requested) {
    icon = <Loader size={16} />;
    content = (
      <>
        {page && status.running?.scope === null && !requested ? "Scan of all credentials in progress" : "Scan in progress"}
        {status.running ? <> · started <RelativeTime iso={status.running.startedAt} /></> : null}
        <span className="sr-only">. Keep this page open until it finishes.</span>
      </>
    );
  } else if (status.stale && status.lastSuccessfulAt) {
    // Kumo's light-mode warning text is below 4.5:1, so only the icon carries the warning color.
    icon = <WarningIcon size={16} className="text-kumo-warning" aria-hidden="true" />;
    tone = "text-kumo-default";
    content = (
      <>
        Last successful scan <RelativeTime iso={status.lastSuccessfulAt} focusable />
        {next}
      </>
    );
  } else if (status.lastRun?.finishedAt) {
    const errors = status.lastRun.status === "partial" || status.lastRun.status === "failed";
    if (errors) {
      icon =
        status.lastRun.status === "failed" ? (
          <XCircleIcon size={16} className="text-kumo-danger" aria-hidden="true" />
        ) : (
          <WarningIcon size={16} className="text-kumo-warning" aria-hidden="true" />
        );
    }
    content = (
      <>
        Last scanned <RelativeTime iso={status.lastRun.finishedAt} focusable />
        {errors ? " with errors" : ""}
        {next}
      </>
    );
  } else {
    icon = <WarningIcon size={16} className="text-kumo-subtle" aria-hidden="true" />;
    content = <>No scan has run yet{next}</>;
  }

  return (
    <p aria-live="polite" className={`m-0 flex items-start gap-2 text-base ${tone}`}>
      <span className="flex h-lh items-center">{icon}</span>
      <span>{content}</span>
    </p>
  );
}
