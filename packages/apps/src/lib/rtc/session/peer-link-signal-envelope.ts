import type { SignalingChannel } from "@/lib/rtc/types";

/**
 * Offer, answer and ICE of one mesh, carried on the Team presence data channel
 * (label `presence`) next to `collab-reuse`. The presence link is a
 * DTLS-authenticated channel to one server-known account; the receiver binds
 * `from` to that account through its own server roster (`peer-link-signal.ts`).
 */
export const RTC_SIGNAL_ENVELOPE_KIND = "rtc-signal" as const;

/** A larger serialized envelope is dropped before parsing (a video SDP is a few KB). */
export const RTC_SIGNAL_MAX_BYTES = 32 * 1024;

export type RtcSignalType = "offer" | "answer" | "ice";

export type RtcSignalEnvelope = {
  v: 1;
  kind: typeof RTC_SIGNAL_ENVELOPE_KIND;
  /** The mesh that applies it. */
  channel: SignalingChannel;
  /** The mesh's room id. */
  room: string;
  /** Sender's peer id in that room. Only a claim: checked against the receiver's roster. */
  from: string;
  /** Receiver's peer id in that room. Other tabs of the same user drop it. */
  to: string;
  type: RtcSignalType;
  /** What the PHP route would carry: a session description, or `{candidates:[…]}`. */
  payload: unknown;
};

const TYPES = new Set<string>(["offer", "answer", "ice"]);

const CHANNELS = new Set<string>(["meet", "collab", "principal", "chat", "sheet", "slides"]);

/** UTF-8 size of a serialized envelope, exact only when it could be near the limit. */
export function rtcSignalTooLarge(raw: string): boolean {
  if (raw.length > RTC_SIGNAL_MAX_BYTES) return true;
  if (raw.length * 3 <= RTC_SIGNAL_MAX_BYTES) return false;
  return new TextEncoder().encode(raw).byteLength > RTC_SIGNAL_MAX_BYTES;
}

export function isRtcSignalType(type: string): type is RtcSignalType {
  return TYPES.has(type);
}

/** Parse an inbound presence-channel frame; anything else (or too large) yields null. */
export function parseRtcSignalEnvelope(raw: string): RtcSignalEnvelope | null {
  if (rtcSignalTooLarge(raw)) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  if (row.v !== 1 || row.kind !== RTC_SIGNAL_ENVELOPE_KIND) return null;
  if (typeof row.channel !== "string" || !CHANNELS.has(row.channel)) return null;
  for (const key of ["room", "from", "to"] as const) {
    if (typeof row[key] !== "string" || row[key] === "") return null;
  }
  if (typeof row.type !== "string" || !isRtcSignalType(row.type)) return null;
  if (row.payload === undefined || row.payload === null) return null;
  return {
    v: 1,
    kind: RTC_SIGNAL_ENVELOPE_KIND,
    channel: row.channel as SignalingChannel,
    room: row.room as string,
    from: row.from as string,
    to: row.to as string,
    type: row.type,
    payload: row.payload,
  };
}
