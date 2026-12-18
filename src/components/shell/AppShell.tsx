import { Suspense, useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { Badge, Banner, CloudflareLogo, Sidebar, Tooltip, useSidebar } from "@cloudflare/kumo";
import { WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useMe, useStatus } from "../../api/queries";
import { SessionExpiredError } from "../../api/client";
import { activeFixtureName } from "../../lib/overrides";
import { useSessionExpired } from "../../lib/session";
import { APP_NAME } from "../../lib/use-document-title";
import { NAV_GROUPS, formatCount } from "./nav";
import { AccountMenu } from "./AccountMenu";
import { PageFallback } from "../PageContainer";
import { ScreenErrorBoundary } from "../ErrorBoundary";

const SIDEBAR_OPEN_KEY = "cem.sidebar-open";

function initialSidebarOpen(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_OPEN_KEY);
    if (saved === "true" || saved === "false") return saved === "true";
  } catch {
    // Storage unavailable: fall back to the width-based default.
  }
  return window.matchMedia("(min-width: 1024px)").matches;
}

export function AppShell() {
  const [open, setOpen] = useState(initialSidebarOpen);
  // Kumo also changes `open` on its own (for example around the mobile breakpoint), so only
  // changes that follow a click on the collapse button are remembered.
  const userToggled = useRef(false);

  // Kumo closes the sidebar below the mobile breakpoint; restore the saved choice (or the width default)
  // when the window crosses 1024 px again (spec 3.1).
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setOpen(initialSidebarOpen());
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!userToggled.current) return;
    userToggled.current = false;
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, String(next));
    } catch {
      // Not remembered when storage is unavailable.
    }
  };

  return (
    <Sidebar.Provider
      open={open}
      onOpenChange={handleOpenChange}
      variant="sidebar"
      collapsible="icon"
      mobileBreakpoint={768}
      // A definite height lets the sidebar fill the viewport; the content column scrolls on its own.
      className="h-svh"
    >
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-kumo-base focus:px-3 focus:py-2 focus:text-base focus:ring focus:ring-kumo-line"
      >
        Skip to content
      </a>
      <AppSidebar onUserToggle={() => (userToggled.current = true)} />
      {/* `relative` makes this the containing block for absolutely positioned content (sr-only text included),
          so it scrolls inside this box instead of stretching the document. */}
      <div className="relative flex h-svh min-w-0 flex-1 flex-col overflow-y-auto bg-kumo-overlay">
        <MobileTopBar />
        <main id="content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
          <ShellContent />
        </main>
      </div>
    </Sidebar.Provider>
  );
}

function AppSidebar({ onUserToggle }: { onUserToggle: () => void }) {
  const me = useMe();
  const status = useStatus();
  const { pathname } = useLocation();
  const { setOpenMobile } = useSidebar();
  const lastPathname = useRef(pathname);

  // Close the mobile sheet after navigating (spec 5.0).
  useEffect(() => {
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  return (
    <Sidebar>
      <Sidebar.Header>
        <div className="flex min-w-0 items-center gap-2">
          <CloudflareLogo variant="glyph" height={20} aria-hidden="true" className="shrink-0" />
          <span className="truncate text-base font-semibold group-data-[state=collapsed]/sidebar:hidden">
            {APP_NAME}
          </span>
        </div>
      </Sidebar.Header>

      {me.isPending ? (
        <Sidebar.Loading label="Loading navigation" />
      ) : (
        <Sidebar.Content>
          {NAV_GROUPS.map((group, index) => (
            <Sidebar.Group key={group.label ?? index}>
              {group.label && <Sidebar.GroupLabel>{group.label}</Sidebar.GroupLabel>}
              <Sidebar.Menu>
                {group.items.map((item) => {
                  const count = status.data && item.count ? item.count(status.data) : 0;
                  const countText = count > 0 && item.countText ? item.countText(count) : null;
                  const active = item.isActive(pathname);
                  return (
                    <Sidebar.MenuItem key={item.to}>
                      <Sidebar.MenuButton
                        href={item.to}
                        icon={item.icon}
                        active={active}
                        aria-current={active ? "page" : undefined}
                        aria-label={countText ? `${item.label}, ${countText}` : undefined}
                        tooltip={countText ? `${item.label} · ${countText}` : item.label}
                      >
                        {item.label}
                        {count > 0 && (
                          <span aria-hidden="true" className="ml-auto group-data-[state=collapsed]/sidebar:hidden">
                            <Badge variant="secondary">{formatCount(count)}</Badge>
                          </span>
                        )}
                      </Sidebar.MenuButton>
                    </Sidebar.MenuItem>
                  );
                })}
              </Sidebar.Menu>
            </Sidebar.Group>
          ))}
        </Sidebar.Content>
      )}

      {me.data && <AccountMenu me={me.data} extra={<SampleDataBadge />} />}

      {/* The collapse button is desktop-only; the mobile sheet closes with Esc or the backdrop. */}
      <Sidebar.Footer className="hidden md:flex">
        <Sidebar.Trigger onClick={onUserToggle} />
      </Sidebar.Footer>
    </Sidebar>
  );
}

/** Makes it obvious that a fixture-enabled build shows sample data, not real scans. */
function SampleDataBadge() {
  const fixture = activeFixtureName();
  if (!fixture) return null;
  return (
    <Tooltip
      content={`Showing sample data (fixture: ${fixture}). Remove ?fixture from the URL to see live data.`}
      render={<span tabIndex={0} className="inline-flex" />}
    >
      <Badge variant="outline">Sample data</Badge>
    </Tooltip>
  );
}

function MobileTopBar() {
  return (
    <header className="sticky top-0 flex h-12 items-center gap-2 border-b border-kumo-line bg-kumo-base px-3 md:hidden">
      <Sidebar.Trigger aria-label="Open navigation" />
      <span className="truncate text-base font-semibold">{APP_NAME}</span>
    </header>
  );
}

const reload = () => window.location.reload();

function ShellContent() {
  const { pathname } = useLocation();
  const me = useMe();
  const sessionExpired = useSessionExpired();
  const meFailed = me.isError && !(me.error instanceof SessionExpiredError);

  return (
    <>
      {(sessionExpired || meFailed) && (
        <div className="mx-auto w-full max-w-[1400px] px-6 pt-6 md:px-8 lg:px-10 lg:pt-9">
          {sessionExpired ? (
            <Banner
              variant="alert"
              className="text-kumo-default"
              icon={<WarningIcon weight="fill" className="text-kumo-warning" />}
              title="Your session expired"
              description="Sign in again to keep using the dashboard. Scans and alerts keep running."
              action={<Banner.Action variant="secondary" onClick={reload}>Reload</Banner.Action>}
            />
          ) : (
            <Banner
              variant="error"
              icon={<WarningCircleIcon weight="fill" />}
              title="Couldn't verify your access"
              description="The dashboard couldn't read your Cloudflare Access identity. Reload the page. If this keeps happening, sign out of Access and sign in again."
              action={<Banner.Action variant="secondary" onClick={reload}>Reload</Banner.Action>}
            />
          )}
        </div>
      )}
      {!meFailed && (
        <ScreenErrorBoundary key={pathname}>
          <Suspense fallback={<PageFallback />}>
            <Outlet />
          </Suspense>
        </ScreenErrorBoundary>
      )}
    </>
  );
}
