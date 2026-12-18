import { activeFixtureName } from "./overrides";

/** Fixtures use a fixed clock so relative times match in every screenshot (spec 13.3). */
export const FIXTURE_NOW = Date.parse("2026-12-10T19:00:00Z");

export function now(): number {
  return activeFixtureName() ? FIXTURE_NOW : Date.now();
}
