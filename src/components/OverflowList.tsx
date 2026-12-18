import type { ReactNode } from "react";
import { Collapsible } from "@cloudflare/kumo";

/**
 * A list that shows the first `visible` items and puts the rest behind a "Show all" toggle. One extra item is shown
 * instead of a toggle that would reveal just it.
 */
export function OverflowList({
  items,
  visible,
  more,
  lines = false,
  render = (item) => item,
  spaced = false,
}: {
  items: string[];
  visible: number;
  more: (n: number) => string;
  /** One item per line (hostnames), instead of a comma-separated list. */
  lines?: boolean;
  /** How to show an item; the item text is also its key. */
  render?: (item: string) => ReactNode;
  /** 4px between items, so an item that wraps doesn't read as two (OAuth sign-ins, decision 68). */
  spaced?: boolean;
}) {
  if (items.length === 0) return <>—</>;
  const limit = items.length <= visible + 1 ? items.length : visible;
  const list = (from: number, to?: number) => (
    <ul className={spaced ? "m-0 flex list-none flex-col gap-1 p-0" : "m-0 list-none p-0"}>
      {items.slice(from, to).map((item) => (
        <li key={item} className="wrap-anywhere">
          {render(item)}
        </li>
      ))}
    </ul>
  );
  const head = lines ? list(0, limit) : <span>{items.slice(0, limit).join(", ")}</span>;
  if (items.length <= limit) return head;
  return (
    <Collapsible.Root>
      {head}
      {/* Left-aligned, so a label that wraps in a narrow column lines up with the items above it. */}
      <Collapsible.DefaultTrigger className="text-left">{more(items.length)}</Collapsible.DefaultTrigger>
      <Collapsible.DefaultPanel>{list(limit)}</Collapsible.DefaultPanel>
    </Collapsible.Root>
  );
}
