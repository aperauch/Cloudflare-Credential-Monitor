/** A small trend line, like the dashboard's WAF Events column. Decorative: callers give the number as text. */
export function Sparkline({ values, width = 88, height = 24 }: { values: number[]; width?: number; height?: number }) {
  const max = Math.max(...values, 0);
  const pad = 2;
  const step = values.length > 1 ? (width - pad * 2) / (values.length - 1) : 0;
  const y = (v: number) => (max === 0 ? height - pad : height - pad - (v / max) * (height - pad * 2));
  const points = values.map((v, i) => `${(pad + i * step).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="shrink-0 overflow-visible">
      <polyline
        points={points}
        fill="none"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        className={max === 0 ? "stroke-kumo-line" : "stroke-kumo-brand"}
      />
    </svg>
  );
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** "6.7K" for tables, with the exact number for screen readers and tooltips. */
export const formatCompact = (n: number) => compact.format(n);
