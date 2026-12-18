import { useCallback } from "react";
import { useNavigate } from "react-router";
import { Button, useKumoToastManager } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { TYPE_PAGES, type TypePage } from "../../shared/labels.ts";
import { ApiError } from "../api/client";
import { scanMutationKey, useRunScan, useStatus } from "../api/queries";
import type { StatusResponse } from "../api/types";
import { formatNumber, plural } from "../lib/format";

/** "all credentials" or a type page's noun, for toasts and the freshness line. */
export const scopeNoun = (scope: string | null) => (scope ? (TYPE_PAGES.find((p) => p.slug === scope)?.noun ?? scope) : "all credentials");

/**
 * Runs a manual scan and reports the result with a toast (spec 5.1 interactions). Without `page` it scans every
 * credential (Overview, All credentials, Sources); with a type page it scans only that page's credentials (decision 45).
 * `running` is true only for a scan of the same scope, so other pages' buttons don't spin.
 */
export function useScanNow(page?: TypePage) {
  const scope = page?.slug ?? null;
  const scan = useRunScan(scope);
  const status = useStatus();
  const requested = useIsMutating({ mutationKey: scanMutationKey(scope) }) > 0;
  const toasts = useKumoToastManager();
  const navigate = useNavigate();
  const client = useQueryClient();

  const run = useCallback(() => {
    scan.mutate(undefined, {
      onSuccess: (result) => {
        const what = page ? page.noun : "credentials";
        if (result.status === "partial" || result.status === "failed") {
          toasts.add({
            variant: "warning",
            title: `${page ? `Scan of ${page.noun}` : "Scan"} finished with errors. ${plural(result.errorCount, "error")}.`,
            actions: [{ children: "View sources", onClick: () => navigate("/sources") }],
          });
        } else {
          toasts.add({ variant: "success", title: `Scan finished. ${formatNumber(result.credentialsFound ?? 0)} ${what} checked.` });
        }
      },
      onError: async (error) => {
        if (error instanceof ApiError && error.status === 409) {
          await client.refetchQueries({ queryKey: ["status"] });
          const other = client.getQueryData<StatusResponse>(["status"])?.running;
          toasts.add({
            variant: "info",
            title: other
              ? `A scan of ${scopeNoun(other.scope)} is running. Try again when it finishes.`
              : "Another scan is running. Try again when it finishes.",
          });
          return;
        }
        toasts.add({
          variant: "error",
          title: "Couldn't start the scan. Try again.",
          actions: [{ children: "Try again", onClick: () => run() }],
        });
      },
    });
  }, [scan, toasts, navigate, client, page]);

  const running = requested || (status.data?.running ? status.data.running.scope === scope : false);
  return { run, running };
}

/**
 * Decision 65: pages that scan every credential (Overview, All credentials) say "Scan all now"; type pages, which scan
 * only their own types, say "Scan now".
 */
export function ScanNowButton({ page, label = "Scan now", className }: { page?: TypePage; label?: string; className?: string }) {
  const { run, running } = useScanNow(page);
  return (
    <Button
      variant="primary"
      icon={ArrowsClockwiseIcon}
      loading={running}
      disabled={running}
      onClick={run}
      className={className}
    >
      {running ? "Scanning…" : label}
    </Button>
  );
}
