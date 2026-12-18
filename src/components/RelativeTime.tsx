import { Tooltip } from "@cloudflare/kumo";
import { formatRelative, formatTimeTooltip } from "../lib/format";
import { useNow } from "../lib/use-now";

/**
 * A relative time ("in 6 days") with the absolute local and UTC time in a tooltip (spec 4.2).
 * Table cells leave `focusable` off to avoid a tab stop per row; the absolute value is also on the detail page.
 */
export function RelativeTime({ iso, focusable = false, className }: { iso: string; focusable?: boolean; className?: string }) {
  const now = useNow();
  return (
    <Tooltip
      content={formatTimeTooltip(iso)}
      render={<time dateTime={iso} tabIndex={focusable ? 0 : undefined} className={className} />}
    >
      {formatRelative(iso, now)}
    </Tooltip>
  );
}
