import type { ReactNode } from "react";
import { Banner, Button, SkeletonLine, Table } from "@cloudflare/kumo";
import { CaretDownIcon, CaretUpDownIcon, CaretUpIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { ApiError, SessionExpiredError } from "../api/client";

/** Full-page or full-section error with a retry (spec 7). */
export function ErrorBanner({
  title,
  error,
  detail,
  onRetry,
}: {
  title: string;
  error: unknown;
  detail?: string;
  onRetry: () => void;
}) {
  // The shell's session-expired banner replaces every other banner (spec 7).
  if (error instanceof SessionExpiredError) return null;
  const code = error instanceof ApiError ? error.status : "network";
  return (
    <Banner
      variant="error"
      icon={<WarningCircleIcon weight="fill" />}
      title={title}
      description={`The dashboard API returned an error (${code}). ${detail ?? "Try again in a moment."}`}
      action={<Banner.Action variant="secondary" onClick={onRetry}>Try again</Banner.Action>}
    />
  );
}

export type SortDirection = "asc" | "desc";

/** Column header with a sort button; announces the direction through aria-sort (spec 10). */
export function SortHead({
  label,
  active,
  direction,
  onSort,
  className,
}: {
  label: string;
  active: boolean;
  direction: SortDirection;
  onSort: () => void;
  className?: string;
}) {
  const Icon = !active ? CaretUpDownIcon : direction === "asc" ? CaretUpIcon : CaretDownIcon;
  return (
    <Table.Head aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"} className={className}>
      <Button
        variant="ghost"
        size="xs"
        onClick={onSort}
        aria-label={`Sort by ${label}`}
        className="-ml-2 gap-1"
      >
        {label}
        <Icon size={12} aria-hidden="true" />
      </Button>
    </Table.Head>
  );
}

/** Skeleton rows with the same columns as the real table, so the layout doesn't shift. */
export function SkeletonRows({ columns, rows = 8, cellClass }: { columns: number; rows?: number; cellClass?: (column: number) => string | undefined }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <Table.Row key={r}>
          {Array.from({ length: columns }, (_, c) => (
            <Table.Cell key={c} className={cellClass?.(c)}>
              <SkeletonLine minWidth={40} maxWidth={90} />
            </Table.Cell>
          ))}
        </Table.Row>
      ))}
    </>
  );
}

/** Definition list row used on the detail and source pages. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-3">
      <dt className="text-base text-kumo-subtle">{label}</dt>
      <dd className="m-0 min-w-0 text-base break-words text-kumo-default">{children}</dd>
    </div>
  );
}
