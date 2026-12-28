import type { RtcPeerCap, RtcPeerCapOnWire } from "@/lib/rtc/types";

/**
 * Signal names that moved from kebab-case to snake_case (#3144). A call can
 * hold browsers on two app versions, and until the removal release (#3146)
 * the server still speaks the old names, so every reader here accepts both.
 * This client sends the new names; a join also lists the old name of each
 * renamed cap, so a server from before #3144 (a rollback) keeps every cap.
 */
const RENAMED = {
  "ice-batch": "ice_batch",
  "meet-dc": "meet_dc",
  "relay-jit": "relay_jit",
  "since-ack": "since_ack",
  "yjs-http": "yjs_http",
  "relay-hint": "relay_hint",
  "yjs-sv": "yjs_sv",
  "udp-blocked": "udp_blocked",
} as const;

export type LegacySignalName = keyof typeof RENAMED;

/** The snake_case name for either spelling; other names pass through. */
export function canonicalSignal(name: string): string {
  return (RENAMED as Record<string, string>)[name] ?? name;
}

/** True when `caps` lists `cap` under its new or its old name. */
export function hasCap(caps: readonly string[] | undefined, cap: string): boolean {
  return caps?.some((entry) => canonicalSignal(entry) === cap) === true;
}

const LEGACY = new Map<string, LegacySignalName>(
  Object.entries(RENAMED).map(([legacy, name]) => [name, legacy as LegacySignalName]),
);

/** Caps for a join: the new names, then the old name of each renamed one (#3144, until #3146). */
export function withLegacyCaps(caps: readonly RtcPeerCap[]): RtcPeerCapOnWire[] {
  const legacy = caps.flatMap((cap) => (LEGACY.get(cap) as RtcPeerCapOnWire | undefined) ?? []);
  return [...caps, ...legacy];
}
