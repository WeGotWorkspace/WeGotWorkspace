/**
 * Whether the push stream is healthy right now, in this tab or the one that holds it (#2296).
 * Read from the connectivity hub that `browser-online` keeps on `window`; a module of its own so
 * the account reads (`http.ts`) can ask without pulling the whole connectivity hub in.
 */
export function readPushHealthy(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as Window & { __wgwConnectivityHub?: { pushHealthy?: boolean } };
  return w.__wgwConnectivityHub?.pushHealthy === true;
}
