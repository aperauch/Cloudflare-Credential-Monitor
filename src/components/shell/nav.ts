import type { ComponentType } from "react";
import {
  BellIcon,
  BellRingingIcon,
  CertificateIcon,
  HardDrivesIcon,
  KeyIcon,
  PlugsConnectedIcon,
  RobotIcon,
  ShieldCheckIcon,
  ShieldStarIcon,
  SignInIcon,
  SquaresFourIcon,
  StackIcon,
  UserGearIcon,
  UserIcon,
} from "@phosphor-icons/react";
import { TYPE_PAGES } from "../../../shared/labels.ts";
import type { StatusResponse } from "../../api/types";

export interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  isActive: (pathname: string) => boolean;
  /** Count shown next to the label (spec 3.1). */
  count?: (status: StatusResponse) => number;
  /** Text after the label in the accessible name and the collapsed tooltip, e.g. "9 need action". */
  countText?: (count: number) => string;
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

const PAGE_ICON: Record<string, NavItem["icon"]> = {
  "account-tokens": KeyIcon,
  "user-tokens": UserIcon,
  "service-tokens": RobotIcon,
  "edge-certificates": ShieldCheckIcon,
  "origin-certificates": HardDrivesIcon,
  "mtls-certificates": CertificateIcon,
  "gateway-certificates": ShieldStarIcon,
};

const needAction = (count: number) => `${count} need action`;

/** Sidebar groups (decision 42): Overview, credentials by type, activity, and settings. */
export const NAV_GROUPS: NavGroup[] = [
  {
    items: [{ to: "/", label: "Overview", icon: SquaresFourIcon, isActive: (pathname) => pathname === "/" }],
  },
  {
    label: "Credentials",
    items: [
      {
        to: "/credentials",
        label: "All credentials",
        icon: StackIcon,
        isActive: (pathname) => pathname === "/credentials" || pathname.startsWith("/credentials/"),
        count: (status) => status.counts.needsAction,
        countText: needAction,
      },
      ...TYPE_PAGES.map(
        (page): NavItem => ({
          to: `/${page.slug}`,
          label: page.label,
          icon: PAGE_ICON[page.slug],
          isActive: (pathname) => pathname === `/${page.slug}`,
          count: (status) => page.types.reduce((n, t) => n + (status.typeCounts?.[t]?.needsAction ?? 0), 0),
          countText: needAction,
        }),
      ),
    ],
  },
  {
    label: "Activity",
    items: [
      {
        to: "/alerts",
        label: "Alert history",
        icon: BellRingingIcon,
        isActive: (pathname) => pathname.startsWith("/alerts"),
        count: (status) => status.failedAlerts,
        countText: (count) => `${count} failed to deliver`,
      },
      // Decision 63: OAuth sign-ins and managed OAuth. Activity, not credentials: nothing here has an expiry date.
      { to: "/oauth", label: "OAuth", icon: SignInIcon, isActive: (pathname) => pathname.startsWith("/oauth") },
    ],
  },
  {
    label: "Settings",
    items: [
      {
        to: "/sources",
        label: "Sources",
        icon: PlugsConnectedIcon,
        isActive: (pathname) => pathname.startsWith("/sources"),
        count: (status) => status.failedSources.length,
        countText: (count) => `${count} with errors`,
      },
      { to: "/notifications", label: "Notifications", icon: BellIcon, isActive: (pathname) => pathname.startsWith("/notifications") },
      { to: "/admins", label: "Admins", icon: UserGearIcon, isActive: (pathname) => pathname.startsWith("/admins") },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

export function formatCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}
