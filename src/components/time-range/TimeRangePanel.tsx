import { useMemo, useState } from "react";
import { CalendarDate, fromDate, toCalendarDate, toZoned } from "@internationalized/date";
import { I18nProvider } from "react-aria-components";
import { Button, DatePicker, Input, Radio } from "@cloudflare/kumo";
import { now as clockNow } from "../../lib/clock";
import { MAX_RANGE_MS, PRESETS, customLabel, durationKey, durationLabel, type TimeRange } from "../../lib/time-range";
import { zoneId, zoneShortLabel, type ZoneChoice } from "../../lib/time-zone";
import type { RangeChoice } from "../TimeRangePicker";
import { DateTimeField } from "./DateTimeField";
import { parseRangeText } from "./parse";

const EXAMPLES = "For example: 3h, last 2 days, yesterday 9am to now, since Monday, Dec 3 to Dec 5";

/** The time range picker's popover content (decision 44). Loaded when the picker first opens. */
export default function TimeRangePanel({
  value,
  zone,
  onZoneChange,
  onChoose,
}: {
  value: TimeRange;
  zone: ZoneChoice;
  onZoneChange: (zone: ZoneChoice) => void;
  onChoose: (choice: RangeChoice) => void;
}) {
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState<string | null>(null);
  const [start, setStart] = useState<number | null>(value.from);
  const [end, setEnd] = useState<number | null>(value.to);
  const [error, setError] = useState<string | null>(null);
  const tz = zoneId(zone);
  const now = clockNow();

  const parsed = useMemo(() => parseRangeText(typed, clockNow(), zone), [typed, zone]);
  const preview = parsed ? (parsed.kind === "relative" ? durationLabel(parsed.ms) : customLabel(parsed.from, parsed.to, zone)) : null;

  const applyTyped = () => {
    if (!parsed) return setTypedError("Couldn't read that range. Try 3h, yesterday 9am to now, or Dec 3 to Dec 5.");
    onChoose(parsed.kind === "relative" ? { preset: durationKey(parsed.ms) } : { from: parsed.from, to: parsed.to });
  };

  const apply = () => {
    if (start === null || end === null) return setError("Enter a start and an end.");
    if (start >= end) return setError("The start has to be before the end.");
    if (end - start > MAX_RANGE_MS) return setError("Choose a range of 365 days or less.");
    onChoose({ from: start, to: Math.min(end, clockNow()) });
  };

  // The calendar works in the browser's zone; convert its days to and from the chosen zone.
  const dayIn = (ms: number) => toCalendarDate(fromDate(new Date(ms), tz));
  const asLocalDate = (d: CalendarDate) => new Date(d.year, d.month - 1, d.day);
  const fromLocalDate = (d: Date) => new CalendarDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
  const startOfDay = (d: CalendarDate) => toZoned(d, tz).toDate().getTime();
  const endOfDay = (d: CalendarDate) => Math.min(toZoned(d.add({ days: 1 }), tz).toDate().getTime() - 60_000, clockNow());
  const today = asLocalDate(dayIn(now));

  return (
    <I18nProvider locale="en-US">
      {/* Laid out like the Cloudflare dashboard's picker (decision 49): a custom range bar, the calendar and presets
          side by side, Start and End, then the time zone and Apply on one row. */}
      <div className="flex flex-col">
        <div className="border-b border-kumo-line">
          <Input
            className="h-11 w-full rounded-none bg-transparent px-4 shadow-none ring-0 focus:ring-0 focus-visible:ring-2 focus-visible:ring-kumo-focus/50 focus-visible:ring-inset"
            aria-label="Custom range"
            placeholder="Custom range: 3h, yesterday 9am to now…"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setTypedError(null);
              // Show what was understood in the calendar and the Start and End fields too.
              const next = parseRangeText(event.target.value, clockNow(), zone);
              if (next) {
                setStart(next.kind === "relative" ? clockNow() - next.ms : next.from);
                setEnd(next.kind === "relative" ? clockNow() : next.to);
                setError(null);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyTyped();
              }
            }}
            aria-describedby="custom-range-note"
            aria-invalid={typedError ? true : undefined}
          />
          {/* Only while typing: what Enter applies, or why it can't. */}
          <p
            id="custom-range-note"
            aria-live="polite"
            className={`m-0 px-4 pb-2.5 text-sm ${typedError ? "text-kumo-danger" : "text-kumo-subtle"} ${typedError || preview ? "" : "sr-only"}`}
          >
            {typedError ?? (preview ? `Press Enter for ${preview}` : EXAMPLES)}
          </p>
        </div>
        <div className="grid border-b border-kumo-line sm:grid-cols-[auto_minmax(0,1fr)]">
          <div className="flex justify-center p-3 sm:border-r sm:border-kumo-line">
            <DatePicker
              mode="range"
              // Filled month arrows, like the dashboard's.
              className="[&_nav_button]:bg-kumo-fill"
              selected={{ from: start !== null ? asLocalDate(dayIn(start)) : undefined, to: end !== null ? asLocalDate(dayIn(end)) : undefined }}
              onChange={(range) => {
                if (range?.from) setStart(startOfDay(fromLocalDate(range.from)));
                if (range?.to) setEnd(endOfDay(fromLocalDate(range.to)));
                else if (range?.from) setEnd(endOfDay(fromLocalDate(range.from)));
                setError(null);
              }}
              disabled={{ after: today }}
              defaultMonth={start !== null ? asLocalDate(dayIn(start)) : today}
            />
          </div>
          <ul className="m-0 grid list-none grid-cols-2 content-start gap-0.5 p-2 sm:flex sm:flex-col" aria-label="Presets">
            {PRESETS.map((p) => {
              const current = value.preset === p.key;
              return (
                <li key={p.key}>
                  <Button
                    variant="ghost"
                    className={`w-full justify-start ${current ? "bg-kumo-tint" : ""}`}
                    aria-pressed={current}
                    onClick={() => onChoose({ preset: p.key })}
                  >
                    {p.label}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="grid gap-3 p-3 sm:grid-cols-2">
          <DateTimeField
            label="Start"
            value={start}
            timeZone={tz}
            invalid={Boolean(error) && (start === null || (end !== null && start >= end))}
            onChange={(v) => {
              setStart(v);
              setError(null);
            }}
          />
          <DateTimeField
            label="End"
            value={end}
            timeZone={tz}
            invalid={Boolean(error) && end === null}
            onChange={(v) => {
              setEnd(v);
              setError(null);
            }}
          />
          {error && (
            <p role="alert" className="m-0 text-base text-kumo-danger sm:col-span-2">
              {error}
            </p>
          )}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-kumo-line p-3">
          <Radio.Group appearance="segmented" value={zone} onValueChange={(v) => onZoneChange(v as ZoneChoice)}>
            <Radio.Legend className="sr-only">Time zone</Radio.Legend>
            <Radio.Item value="local" label={zoneShortLabel("local")} />
            <Radio.Item value="utc" label="UTC" />
          </Radio.Group>
          <Button variant="primary" onClick={apply}>
            Apply
          </Button>
        </div>
      </div>
    </I18nProvider>
  );
}
