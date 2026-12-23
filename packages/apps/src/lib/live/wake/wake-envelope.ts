/**
 * The one room-wake envelope (Epic #2980, spec section 2). It says only "someone in this room
 * wrote something, check your feed". No ids, titles, paths, collections, counts or usernames,
 * ever: the receiver already knows the sender from the room roster, and its own bell read and
 * pull decide what it may see.
 */
export type WakeEnvelope = { v: 1; kind: "check-now" };

/** A fresh wake envelope; never add a field (a scoped wake needs a new spec, see #2980). */
export function wakeEnvelope(): WakeEnvelope {
  return { v: 1, kind: "check-now" };
}

/**
 * Reads a wake from a parsed data-channel message. Every field besides `v` and `kind` is
 * dropped, so a buggy or hostile peer cannot pass anything on through a wake.
 */
export function parseWakeEnvelope(value: unknown): WakeEnvelope | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as { v?: unknown; kind?: unknown };
  return row.v === 1 && row.kind === "check-now" ? wakeEnvelope() : null;
}
