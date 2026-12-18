import { useSyncExternalStore } from "react";
import { getOverride } from "./overrides";

export type ThemePreference = "system" | "light" | "dark";
type Mode = "light" | "dark";

const KEY = "cem.theme";
const CHANGE = "cem-theme-change";
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

/** The user's choice from the account menu. System (follow the OS) is the default. */
export function getThemePreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch {
    // Storage unavailable: use the default.
  }
  return "system";
}

function resolveMode(): Mode {
  // `?theme=light|dark` (dev and preview builds) wins, so fixture screenshots can force a mode.
  const override = getOverride("theme");
  if (override === "light" || override === "dark") return override;
  const preference = getThemePreference();
  if (preference !== "system") return preference;
  return darkQuery().matches ? "dark" : "light";
}

function applyMode(): void {
  const mode = resolveMode();
  document.documentElement.setAttribute("data-mode", mode);
  document.documentElement.style.colorScheme = mode;
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    if (preference === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, preference);
  } catch {
    // Not remembered when storage is unavailable; still applied for this page.
  }
  applyMode();
  window.dispatchEvent(new Event(CHANGE));
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener(CHANGE, onChange);
      window.addEventListener("storage", onChange);
      return () => {
        window.removeEventListener(CHANGE, onChange);
        window.removeEventListener("storage", onChange);
      };
    },
    getThemePreference,
    () => "system",
  );
}

/** Applies the saved choice, follows the OS live while it's System, and syncs other tabs. */
export function initTheme(): void {
  applyMode();
  darkQuery().addEventListener("change", applyMode);
  window.addEventListener("storage", (event) => {
    if (event.key === KEY) applyMode();
  });
}
