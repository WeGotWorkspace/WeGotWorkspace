/**
 * The one way to reach Temporal in the apps: the browser's built-in `Temporal` when it has
 * one, else `@js-temporal/polyfill` (Safari and older browsers). The native one is many
 * times faster; the polyfill and its BigInt math were most of Calendar's CPU time (#3264).
 *
 * Import `Temporal` from here, never from the polyfill: a lint rule (wgw-temporal) blocks
 * direct imports. Objects of the two implementations do not mix, so every caller has to get
 * the same one. Types stay the polyfill's; the native API is the same shape.
 */
import { Temporal as PolyfillTemporal } from "@js-temporal/polyfill";

type TemporalApi = typeof PolyfillTemporal;

/** The browser's own `Temporal`, or `undefined` where it has none. */
export function nativeTemporal(): TemporalApi | undefined {
  return (globalThis as { Temporal?: TemporalApi }).Temporal;
}

export const Temporal: TemporalApi = nativeTemporal() ?? PolyfillTemporal;

/** The polyfill, for tests that compare it with the native implementation. */
export { PolyfillTemporal };

// Type names callers use as `Temporal.PlainDate` and so on.
// eslint-disable-next-line @typescript-eslint/no-namespace
export declare namespace Temporal {
  export type Instant = PolyfillTemporal.Instant;
  export type ZonedDateTime = PolyfillTemporal.ZonedDateTime;
  export type PlainDate = PolyfillTemporal.PlainDate;
  export type PlainTime = PolyfillTemporal.PlainTime;
  export type PlainDateTime = PolyfillTemporal.PlainDateTime;
  export type PlainYearMonth = PolyfillTemporal.PlainYearMonth;
  export type PlainMonthDay = PolyfillTemporal.PlainMonthDay;
  export type Duration = PolyfillTemporal.Duration;
  export type DurationLike = PolyfillTemporal.DurationLike;
  export type ComparisonResult = PolyfillTemporal.ComparisonResult;
}
