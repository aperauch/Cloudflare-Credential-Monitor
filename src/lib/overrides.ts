// Dev and preview overrides from spec 13.3: ?fixture=, ?role=, ?theme=, ?fail=.
// They're kept in sessionStorage so in-app navigation keeps them. An empty value clears one.

export const FIXTURE_NAMES = [
  "default",
  "empty",
  "empty-no-sources",
  "empty-scanned",
  "all-clear",
  "no-results",
  "loading",
  "error",
  "me-error",
  "partial",
  "scan-failed",
  "never-succeeded",
  "stale",
  "scan-running",
  "no-channels",
  "truncated",
  "large",
  "viewer",
  "session-expired",
  "alerts-failed",
  "notifications-failing",
  "notifications-partial",
  "notifications-no-sender",
  "notifications-one-channel",
  "notifications-m365",
  "notifications-no-email-binding",
  "notifications-email-error",
  "notifications-tests-limited",
  "sources-missing-secret",
  "sources-no-members",
  "sources-partial-members",
  "sources-no-audit-logs",
  "sources-all-monitored",
  "oauth-apps-none",
  "oauth-apps-unreadable",
  "oauth-apps-partial",
  "oauth-signins-none",
  "oauth-signins-unavailable",
  "oauth-signins-partial",
  "oauth-signins-one",
  "sources-viewer-uncovered",
  "sources-token-failing",
  "detail-user-token",
  "detail-service-token",
  "detail-certificate",
  "detail-expired",
  "detail-leaked",
  "detail-cert-failing",
  "detail-cert-never-issued",
  "detail-cert-covered",
  "detail-renewing",
  "detail-no-expiry",
  "detail-disabled",
  "detail-muted",
  "detail-removed",
  "detail-source-removed",
  "detail-not-found",
  "detail-not-refreshed",
] as const;

export type FixtureName = (typeof FIXTURE_NAMES)[number];

// Phase 1 has no API yet, so fixture-enabled builds fall back to the default fixture.
// Phase 3 changes this to null, so dev uses the real API unless ?fixture= is set.
// Phase 3: the real API by default; add ?fixture=<name> to switch to sample data (spec 13.3).
const DEFAULT_FIXTURE: FixtureName | null = null;

const KEYS = ["fixture", "role", "theme", "fail"] as const;
type OverrideKey = (typeof KEYS)[number];

const storageKey = (key: OverrideKey) => `cem.${key}`;

export function initOverrides(): void {
  if (!__FIXTURES__) return;
  const params = new URLSearchParams(window.location.search);
  for (const key of KEYS) {
    if (!params.has(key)) continue;
    const value = params.get(key) ?? "";
    try {
      if (value) sessionStorage.setItem(storageKey(key), value);
      else sessionStorage.removeItem(storageKey(key));
    } catch {
      // Storage can be unavailable (for example in some private modes). Overrides are best effort.
    }
  }
}

export function getOverride(key: OverrideKey): string | null {
  if (!__FIXTURES__) return null;
  try {
    return sessionStorage.getItem(storageKey(key));
  } catch {
    return null;
  }
}

export function activeFixtureName(): FixtureName | null {
  if (!__FIXTURES__) return null;
  const requested = getOverride("fixture");
  if (requested && (FIXTURE_NAMES as readonly string[]).includes(requested)) {
    return requested as FixtureName;
  }
  if (requested) console.warn(`Unknown fixture "${requested}". Using the live API.`);
  return DEFAULT_FIXTURE;
}
