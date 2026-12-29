// Experiment B (perf spike, not product code): use the browser's native Temporal when it
// has one, else the polyfill. Wired in by vite.native-temporal.config.ts as an alias of
// "@js-temporal/polyfill"; the polyfill itself is imported by path to avoid the alias.
import { Temporal as PolyfillTemporal } from "../../../node_modules/.pnpm/@js-temporal+polyfill@0.5.1/node_modules/@js-temporal/polyfill/dist/index.esm.js";

type T = typeof PolyfillTemporal;
export const Temporal: T = ((globalThis as { Temporal?: T }).Temporal ?? PolyfillTemporal) as T;
