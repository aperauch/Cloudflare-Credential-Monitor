import { Badge, DropdownMenu, Tooltip } from "@cloudflare/kumo";
import { CaretUpDownIcon, DesktopIcon, MoonIcon, SignOutIcon, SunIcon, UserCircleIcon } from "@phosphor-icons/react";
import type { Me } from "../../api/types";
import { setThemePreference, useThemePreference, type ThemePreference } from "../../lib/theme";

const THEMES: { value: ThemePreference; label: string; icon: typeof SunIcon }[] = [
  { value: "system", label: "System", icon: DesktopIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
];

/** Ends the Access session for this app; Access then shows its sign-in page again. */
const signOut = () => window.location.assign(`${window.location.origin}/cdn-cgi/access/logout`);

/** Sidebar footer: who's signed in, their role, the color theme, and sign out. */
export function AccountMenu({ me, extra }: { me: Me; extra?: React.ReactNode }) {
  const theme = useThemePreference();
  const role = me.role === "admin" ? "Admin" : "Viewer";
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-t border-kumo-line px-2 py-2">
      <DropdownMenu>
        <Tooltip
          content={`${me.email} · ${role}`}
          side="right"
          render={
            <DropdownMenu.Trigger
              render={
                <button
                  type="button"
                  aria-label={`Account menu for ${me.email}, ${role}`}
                  className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-kumo-tint focus-visible:ring-2 focus-visible:ring-kumo-brand"
                />
              }
            />
          }
        >
          <UserCircleIcon size={20} className="shrink-0 text-kumo-subtle" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-base text-kumo-default group-data-[state=collapsed]/sidebar:hidden">{me.email}</span>
          <CaretUpDownIcon size={16} className="shrink-0 text-kumo-subtle group-data-[state=collapsed]/sidebar:hidden" aria-hidden="true" />
        </Tooltip>
        <DropdownMenu.Content side="top" align="start" className="min-w-56">
          <DropdownMenu.Group>
            <DropdownMenu.Label>Theme</DropdownMenu.Label>
            <DropdownMenu.RadioGroup value={theme} onValueChange={(value) => setThemePreference(value as ThemePreference)}>
              {THEMES.map((t) => (
                <DropdownMenu.RadioItem key={t.value} value={t.value} icon={t.icon} closeOnClick={false}>
                  {t.label}
                  <DropdownMenu.RadioItemIndicator />
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Group>
          <DropdownMenu.Separator />
          <DropdownMenu.Item icon={SignOutIcon} onClick={signOut}>
            Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu>
      <div className="flex flex-wrap items-center gap-1.5 px-2 group-data-[state=collapsed]/sidebar:hidden">
        <Badge variant="secondary">{role}</Badge>
        {extra}
      </div>
    </div>
  );
}
