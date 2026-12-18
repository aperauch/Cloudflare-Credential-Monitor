import { useEffect } from "react";

/**
 * After "Show all" reveals more rows, moves focus to the first one it revealed, so keyboard and screen reader users
 * carry on from there instead of losing their place when the button disappears (WCAG 2.4.3). Mark that row with
 * `data-revealed={group}` and `tabIndex={-1}`; when a list renders twice (table and cards), the visible one wins.
 */
export function useFocusRevealed(revealed: boolean, group: string): void {
  useEffect(() => {
    if (!revealed) return;
    const rows = document.querySelectorAll<HTMLElement>(`[data-revealed="${group}"]`);
    [...rows].find((row) => row.offsetParent !== null)?.focus();
  }, [revealed, group]);
}
