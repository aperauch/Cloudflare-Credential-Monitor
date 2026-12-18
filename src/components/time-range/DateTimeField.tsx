import { useMemo } from "react";
import { fromDate } from "@internationalized/date";
import { DateField, DateInput, DateSegment, I18nProvider, Label } from "react-aria-components";
import { cn } from "@cloudflare/kumo";
import { CalendarDotsIcon } from "@phosphor-icons/react";

/**
 * Date and time entry shown like the Cloudflare dashboard's, "2026-12-10 07:28" (decisions 44 and 49), styled like
 * Kumo's Input. Type digits or use the arrow keys in each segment. `value` is epoch ms, shown in `timeZone`.
 * en-CA gives year-month-day order with English segment names for screen readers; 24-hour time is forced.
 */
export function DateTimeField({
  label,
  value,
  timeZone,
  invalid,
  onChange,
}: {
  label: string;
  value: number | null;
  timeZone: string;
  invalid?: boolean;
  onChange: (value: number | null) => void;
}) {
  // A stable object for the same instant, so re-renders don't reset a segment that's being typed.
  const zoned = useMemo(() => (value === null ? null : fromDate(new Date(value), timeZone)), [value, timeZone]);
  return (
    <I18nProvider locale="en-CA">
      <DateField
        value={zoned}
        onChange={(next) => onChange(next ? next.toDate().getTime() : null)}
        granularity="minute"
        hourCycle={24}
        shouldForceLeadingZeros
        hideTimeZone
        isInvalid={invalid}
        className="flex min-w-0 flex-col gap-1.5"
      >
        <Label className="m-0 text-base text-kumo-subtle select-none">{label}</Label>
        {/* The box holds the calendar icon and the segments; it shows the focus and invalid rings. */}
        <div
          className={cn(
            "flex h-10 min-w-0 items-center gap-2.5 rounded-lg bg-kumo-control px-3 ring ring-kumo-line focus-within:ring-[1.5px] focus-within:ring-kumo-focus/50",
            invalid && "!ring-kumo-danger",
          )}
        >
          <CalendarDotsIcon size={18} className="shrink-0 text-kumo-subtle" aria-hidden="true" />
          <DateInput className="flex min-w-0 flex-1 items-center overflow-x-auto text-base text-kumo-default">
          {(segment) => (
            <DateSegment
              segment={segment}
              className={({ isFocused, isPlaceholder, type }) =>
                cn(
                  "rounded-sm tabular-nums outline-none",
                  type === "literal" ? "px-0 text-kumo-default" : "px-px",
                  isPlaceholder && "text-kumo-placeholder",
                  isFocused && "bg-kumo-brand/20 text-kumo-default",
                )
              }
            >
              {/* en-CA puts ", " between the date and the time; the dashboard uses a space. */}
              {/* A non-breaking space: a plain one would collapse in the flex row. */}
              {({ text, type }) => (type === "literal" && text.trim() === "," ? "\u00a0" : text)}
            </DateSegment>
          )}
          </DateInput>
        </div>
      </DateField>
    </I18nProvider>
  );
}
