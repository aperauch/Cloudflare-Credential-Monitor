import { Banner } from "@cloudflare/kumo";
import { WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import type { StatusResponse } from "../api/types";
import { useIsAdmin } from "../api/queries";
import { formatAbsolute, formatRelative, formatTime, plural } from "../lib/format";
import { useNow } from "../lib/use-now";
import { ActionBanner } from "./ActionBanner";
import { useScanNow } from "./ScanNow";

interface PageBannersProps {
  status: StatusResponse;
  /** Which banners this page shows (spec 7: scan result, then stale, then alerts off). */
  scan?: boolean;
  stale?: boolean;
  alertsOff?: boolean;
  /** Oldest data still shown for sources that failed, for the partial banner. */
  staleSince?: string | null;
}

export function PageBanners({ status, scan = true, stale = true, alertsOff = false, staleSince }: PageBannersProps) {
  const now = useNow();
  const isAdmin = useIsAdmin();
  const scanNow = useScanNow();
  const banners = [];
  const lastRun = status.lastRun;

  if (scan && lastRun && !status.running) {
    if (lastRun.status === "failed" && !status.lastSuccessfulAt) {
      banners.push(
        <ActionBanner
          key="never"
          variant="error"
          icon={<WarningCircleIcon weight="fill" />}
          title="No scan has succeeded yet"
          description="Every scan so far has failed. Check Sources for the errors."
          action={<Banner.Action variant="secondary" href="/sources">View sources</Banner.Action>}
        />,
      );
    } else if (lastRun.status === "failed" && status.lastSuccessfulAt) {
      banners.push(
        <ActionBanner
          key="failed"
          variant="error"
          icon={<WarningCircleIcon weight="fill" />}
          title="The last scan failed"
          description={`No source could be scanned at ${formatTime(lastRun.finishedAt ?? lastRun.startedAt)}. Showing data from the last successful scan, ${formatRelative(status.lastSuccessfulAt, now)}.`}
          action={<Banner.Action variant="secondary" href="/sources">View sources</Banner.Action>}
        />,
      );
    } else if (lastRun.status === "partial" && status.failedSources.length > 0) {
      const labels = status.failedSources.map((s) => s.label);
      const shown = labels.slice(0, 3).join(", ") + (labels.length > 3 ? `, and ${labels.length - 3} more` : "");
      banners.push(
        <ActionBanner
          key="partial"
          variant="alert"
          className="text-kumo-default"
          icon={<WarningIcon weight="fill" className="text-kumo-warning" />}
          title="Some credentials weren't refreshed"
          description={`${status.failedSources.length} of ${status.sourcesConfigured} sources had errors in the last scan: ${shown}. Affected credentials show data from ${staleSince ? formatRelative(staleSince, now) : "an earlier scan"}.`}
          action={<Banner.Action variant="secondary" href="/sources">View sources</Banner.Action>}
        />,
      );
    }
  }

  if (stale && status.stale && status.lastSuccessfulAt) {
    const hours = Math.floor((now - Date.parse(status.lastSuccessfulAt)) / 3_600_000);
    banners.push(
      <ActionBanner
        key="stale"
        variant="alert"
        className="text-kumo-default"
        icon={<WarningIcon weight="fill" className="text-kumo-warning" />}
        title={`Data is ${plural(hours, "hour")} old`}
        description={`The last successful scan was at ${formatAbsolute(status.lastSuccessfulAt)}. Scans run every 6 hours, so at least 2 have been missed. Check Sources for errors, or run a scan now.`}
        action={
          <>
            {/* Always a scan of every credential, whichever page shows it (decision 65). */}
            <Banner.Action variant="secondary" onClick={scanNow.run} disabled={scanNow.running}>
              Scan all now
            </Banner.Action>
            <Banner.Action href="/sources" variant="secondary">
              View sources
            </Banner.Action>
          </>
        }
      />,
    );
  }

  if (alertsOff && status.enabledChannels === 0 && status.sourcesConfigured > 0) {
    banners.push(
      <ActionBanner
        key="alerts-off"
        variant="alert"
        className="text-kumo-default"
        icon={<WarningIcon weight="fill" className="text-kumo-warning" />}
        title="Alerts are off"
        description={
          isAdmin
            ? "No notification channel is turned on, so nobody hears about expiring credentials."
            : "No notification channel is turned on, so nobody hears about expiring credentials. Ask an admin to add a channel."
        }
        action={isAdmin ? <Banner.Action variant="secondary" href="/notifications?channel=new">Add channel</Banner.Action> : undefined}
      />,
    );
  }

  if (banners.length === 0) return null;
  return <div className="flex flex-col gap-3">{banners}</div>;
}
