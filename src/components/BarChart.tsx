import { useCallback, useRef, useState } from "react";
import { formatNumber } from "../lib/format";

export interface BarLayer {
  label: string;
  /** Semantic fill and background tokens, e.g. "fill-kumo-brand" and "bg-kumo-brand". */
  fill: string;
  swatch: string;
}

function formatters(utc: boolean) {
  const timeZone = utc ? "UTC" : undefined;
  return {
    day: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone }),
    time: new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }),
    full: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone, timeZoneName: utc ? "short" : undefined }),
  };
}
const LOCAL = formatters(false);
const UTC = formatters(true);

const TICK_STEPS = [5, 15, 30, 60, 120, 180, 360, 720, 1440, 2 * 1440, 7 * 1440, 14 * 1440, 30 * 1440];
/** Room for one axis label ("10:00 PM", "Dec 10") plus a gap, in CSS pixels. */
const LABEL_SPACE = 88;

/** Bucket indexes on round local times (every hour, every 6 hours, midnight, ...), at most `max` of them. */
function niceTicks(series: { at: string }[], bucketMinutes: number, spanMinutes: number, max: number, utc: boolean): number[] {
  const step = TICK_STEPS.find((m) => m >= bucketMinutes && spanMinutes / m <= max) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const ticks: number[] = [];
  series.forEach((s, i) => {
    const d = new Date(s.at);
    const minuteOfDay = utc ? d.getUTCHours() * 60 + d.getUTCMinutes() : d.getHours() * 60 + d.getMinutes();
    const day = utc ? Math.floor(d.getTime() / 86_400_000) : localDay(d);
    if (step < 1440 ? minuteOfDay % step === 0 : minuteOfDay === 0 && day % (step / 1440) === 0) ticks.push(i);
  });
  return ticks;
}

/** Centered labels only: drop ticks too close to an edge or to the previous label. */
function placeTicks(ticks: number[], count: number, width: number): number[] {
  if (width === 0) return [];
  const kept: number[] = [];
  let last = -Infinity;
  for (const index of ticks) {
    const x = (index / count) * width;
    if (x < LABEL_SPACE / 2 || x > width - LABEL_SPACE / 2 || x - last < LABEL_SPACE) continue;
    kept.push(index);
    last = x;
  }
  return kept;
}

/** Width of an element, kept current with a ResizeObserver. */
function useWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect();
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    observer.current = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.current.observe(node);
  }, []);
  return [ref, width];
}

const localDay = (d: Date) => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000));

/**
 * Stacked bar chart drawn as SVG (decision 42: no chart library). Bars stack `values` in `layers` order from the
 * bottom. Each bar has a native tooltip; screen readers get the summary and a table of the non-empty buckets.
 */
export function BarChart({
  series,
  layers,
  bucketMinutes,
  utc = false,
  summary,
  emptyText,
  unit,
}: {
  series: { at: string; values: number[] }[];
  layers: BarLayer[];
  bucketMinutes: number;
  /** Axis labels, tooltips, and the table in UTC instead of the browser's zone (decision 44). */
  utc?: boolean;
  summary: string;
  emptyText: string;
  unit: string;
}) {
  const width = 840;
  const height = 120;
  const totals = series.map((s) => s.values.reduce((a, b) => a + b, 0));
  const max = Math.max(...totals, 0);
  const barWidth = width / Math.max(series.length, 1);
  const spanMinutes = series.length * bucketMinutes;
  const f = utc ? UTC : LOCAL;
  const tickFormat = spanMinutes >= 2 * 1440 ? f.day : f.time;
  const [axis, axisWidth] = useWidth<HTMLDivElement>();
  const ticks = placeTicks(niceTicks(series, bucketMinutes, spanMinutes, Math.max(2, Math.floor(axisWidth / LABEL_SPACE)), utc), series.length, axisWidth);
  const nonEmpty = series.filter((_, i) => totals[i] > 0);

  return (
    <figure className="relative m-0 flex flex-col gap-2">
      {layers.length > 1 && (
        <div aria-hidden="true" className="flex flex-wrap gap-x-4 gap-y-1 text-base text-kumo-subtle">
          {layers.map((layer) => (
            <span key={layer.label} className="flex items-center gap-1.5">
              <span className={`size-2.5 rounded-sm ${layer.swatch}`} />
              {layer.label}
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={summary} className="h-32 w-full">
          <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} className="stroke-kumo-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={width} y1={0.5} y2={0.5} className="stroke-kumo-hairline" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          {series.map((s, i) => {
            if (totals[i] === 0) return null;
            let y = height;
            const x = i * barWidth + Math.min(0.5, barWidth * 0.1);
            const w = Math.max(barWidth - Math.min(1, barWidth * 0.2), 0.5);
            return (
              <g key={s.at}>
                <title>
                  {`${f.full.format(new Date(s.at))}: ${layers.map((l, j) => `${formatNumber(s.values[j] ?? 0)} ${l.label.toLowerCase()}`).join(", ")}`}
                </title>
                {/* An invisible full-height target so thin bars still show their tooltip. */}
                <rect x={i * barWidth} y={0} width={barWidth} height={height} fill="transparent" />
                {s.values.map((v, j) => {
                  if (v === 0) return null;
                  const h = Math.max((v / max) * (height - 4), 1);
                  y -= h;
                  return <rect key={layers[j].label} x={x} y={y} width={w} height={h} className={layers[j].fill} />;
                })}
              </g>
            );
          })}
        </svg>
        {max === 0 && (
          <p className="absolute inset-0 m-0 flex items-center justify-center text-base text-kumo-subtle" aria-hidden="true">
            {emptyText}
          </p>
        )}
      </div>
      <div ref={axis} aria-hidden="true" className="relative h-5 overflow-hidden text-base text-kumo-subtle">
        {ticks.map((index) => (
          <span
            key={index}
            className="absolute top-0 -translate-x-1/2 whitespace-nowrap"
            style={{ left: `${(index / series.length) * 100}%` }}
          >
            {tickFormat.format(new Date(series[index].at))}
          </span>
        ))}
      </div>
      <figcaption className="sr-only">
        {nonEmpty.length === 0 ? (
          emptyText
        ) : (
          <table>
            <caption>{unit} by time</caption>
            <thead>
              <tr>
                <th scope="col">Starting</th>
                {layers.map((l) => (
                  <th key={l.label} scope="col">
                    {l.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {nonEmpty.map((s) => (
                <tr key={s.at}>
                  <td>{f.full.format(new Date(s.at))}</td>
                  {layers.map((l, j) => (
                    <td key={l.label}>{s.values[j] ?? 0}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </figcaption>
    </figure>
  );
}
