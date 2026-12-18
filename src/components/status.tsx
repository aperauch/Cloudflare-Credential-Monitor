import type { ComponentType, ReactNode } from "react";
import { Badge, Loader } from "@cloudflare/kumo";
import {
  ArrowsClockwiseIcon,
  BellSlashIcon,
  CheckCircleIcon,
  ClockCounterClockwiseIcon,
  ClockIcon,
  HourglassMediumIcon,
  InfinityIcon,
  MinusCircleIcon,
  ProhibitIcon,
  ScanIcon,
  TrashIcon,
  WarningCircleIcon,
  WarningOctagonIcon,
  XCircleIcon,
} from "@phosphor-icons/react";
import type { AlertStatus, CredentialStatus, ScanRunSummary, Source } from "../api/types";

// Status semantics from docs/ux/ux-spec.md section 8: every status is an icon plus a text label.

type BadgeVariant = "error" | "warning" | "success" | "info" | "neutral" | "secondary" | "outline";
interface StatusDef {
  variant: BadgeVariant;
  icon: ComponentType<{ size?: number }> | null;
  label: string;
}

// Kumo's light-mode warning text measures about 4:1 on the warning badge; the orange badge text token passes 4.5:1.
const BADGE_CLASS: Partial<Record<BadgeVariant, string>> = { warning: "text-kumo-badge-orange-subtle" };

function StatusBadge({ def, children }: { def: StatusDef; children?: ReactNode }) {
  const Icon = def.icon;
  return (
    <Badge variant={def.variant} className={BADGE_CLASS[def.variant]} icon={Icon ? <Icon size={12} /> : <Loader size={12} />}>
      {children ?? def.label}
    </Badge>
  );
}

export const CREDENTIAL_STATUS: Record<CredentialStatus, StatusDef> = {
  attention: { variant: "error", icon: WarningOctagonIcon, label: "Needs attention" },
  expired: { variant: "error", icon: XCircleIcon, label: "Expired" },
  expiring: { variant: "warning", icon: HourglassMediumIcon, label: "Expiring" },
  renewing: { variant: "info", icon: ArrowsClockwiseIcon, label: "Renewing" },
  ok: { variant: "success", icon: CheckCircleIcon, label: "OK" },
  no_expiry: { variant: "warning", icon: InfinityIcon, label: "No expiry" },
  disabled: { variant: "neutral", icon: ProhibitIcon, label: "Disabled" },
  removed: { variant: "neutral", icon: TrashIcon, label: "Removed" },
};

export const CredentialStatusBadge = ({ status }: { status: CredentialStatus }) => (
  <StatusBadge def={CREDENTIAL_STATUS[status]} />
);

export const MutedBadge = () => <StatusBadge def={{ variant: "secondary", icon: BellSlashIcon, label: "Muted" }} />;

/** Decision 61: an Access application's managed OAuth settings against Cloudflare's recommendations. */
export const OAuthSettingsBadge = ({ longer }: { longer: boolean }) => (
  <StatusBadge
    def={longer ? { variant: "warning", icon: WarningCircleIcon, label: "Longer than recommended" } : { variant: "success", icon: CheckCircleIcon, label: "As recommended" }}
  />
);
export const NotRefreshedBadge = () => (
  <StatusBadge def={{ variant: "outline", icon: ClockCounterClockwiseIcon, label: "Not refreshed" }} />
);
export const ScannerTokenBadge = () => <StatusBadge def={{ variant: "outline", icon: ScanIcon, label: "Scanner token" }} />;

const ALERT_STATUS: Record<AlertStatus, StatusDef> = {
  sent: { variant: "success", icon: CheckCircleIcon, label: "Sent" },
  partial: { variant: "warning", icon: WarningCircleIcon, label: "Partly failed" },
  failed: { variant: "error", icon: XCircleIcon, label: "Failed" },
  pending: { variant: "neutral", icon: ClockIcon, label: "Pending" },
  skipped: { variant: "neutral", icon: MinusCircleIcon, label: "Skipped" },
};
export const AlertStatusBadge = ({ status }: { status: AlertStatus }) => <StatusBadge def={ALERT_STATUS[status]} />;

const RUN_STATUS: Record<ScanRunSummary["status"], StatusDef> = {
  succeeded: { variant: "success", icon: CheckCircleIcon, label: "Succeeded" },
  partial: { variant: "warning", icon: WarningCircleIcon, label: "Completed with errors" },
  failed: { variant: "error", icon: XCircleIcon, label: "Failed" },
  running: { variant: "info", icon: null, label: "Running" },
  interrupted: { variant: "neutral", icon: MinusCircleIcon, label: "Interrupted" },
};
export const RunStatusBadge = ({ status }: { status: ScanRunSummary["status"] }) => <StatusBadge def={RUN_STATUS[status]} />;

const SOURCE_STATUS: Record<Source["status"], StatusDef> = {
  ok: { variant: "success", icon: CheckCircleIcon, label: "OK" },
  partial: { variant: "warning", icon: WarningCircleIcon, label: "Partly failing" },
  failing: { variant: "error", icon: XCircleIcon, label: "Failing" },
  missing_secret: { variant: "error", icon: WarningOctagonIcon, label: "Secret missing" },
  never_scanned: { variant: "neutral", icon: ClockIcon, label: "Not scanned yet" },
};
export const SourceStatusBadge = ({ status }: { status: Source["status"] }) => <StatusBadge def={SOURCE_STATUS[status]} />;
