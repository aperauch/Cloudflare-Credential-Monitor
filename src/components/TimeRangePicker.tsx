import { Suspense, lazy, useState } from "react";
import { Button, Popover, SkeletonLine } from "@cloudflare/kumo";
import { CalendarBlankIcon } from "@phosphor-icons/react";
import type { TimeRange } from "../lib/time-range";
import type { ZoneChoice } from "../lib/time-zone";

export type RangeChoice = { preset: string } | { from: number; to: number };

const loadPanel = () => import("./time-range/TimeRangePanel");
const TimeRangePanel = lazy(loadPanel);

/**
 * Time range control like the Cloudflare dashboard's (decisions 42 and 44). The popover's content, with its date
 * fields and range parser, loads the first time the button is hovered, focused, or opened.
 */
export function TimeRangePicker({
  value,
  zone,
  onChange,
  onZoneChange,
}: {
  value: TimeRange;
  zone: ZoneChoice;
  onChange: (choice: RangeChoice) => void;
  onZoneChange: (zone: ZoneChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const preload = () => void loadPanel();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <Button
            variant="secondary"
            icon={CalendarBlankIcon}
            aria-label={`Time range: ${value.label}`}
            onPointerEnter={preload}
            onFocus={preload}
          />
        }
      >
        {value.label}
      </Popover.Trigger>
      <Popover.Content
        side="bottom"
        align="end"
        // Scrolls inside the space the positioner reports, so it never runs off a short screen.
        className="max-h-[var(--available-height)] w-[min(31rem,calc(100vw-2rem))] overflow-y-auto p-0"
      >
        {open && (
          <Suspense fallback={<PanelSkeleton />}>
            <TimeRangePanel
              value={value}
              zone={zone}
              onZoneChange={onZoneChange}
              onChoose={(choice) => {
                onChange(choice);
                setOpen(false);
              }}
            />
          </Suspense>
        )}
      </Popover.Content>
    </Popover>
  );
}

function PanelSkeleton() {
  return (
    <div className="flex flex-col gap-3 p-3" aria-busy="true" aria-label="Loading time range options">
      <SkeletonLine minWidth={100} maxWidth={100} blockHeight={36} />
      <SkeletonLine minWidth={100} maxWidth={100} blockHeight={240} />
      <SkeletonLine minWidth={100} maxWidth={100} blockHeight={36} />
    </div>
  );
}
