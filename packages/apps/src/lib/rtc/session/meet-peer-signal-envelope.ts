/**
 * SPIKE (meet-peer-signal): Meet offer/answer/ICE carried on the Team presence
 * data channel instead of PHP. Same idea as `collab-reuse-envelope`: the
 * presence link is already DTLS-authenticated to one server-known user, so
 * the receiver can bind `from` to that user through the Meet roster.
 */

export const MEET_PEER_SIGNAL_KIND = "meet-signal" as const;

export type MeetPeerSignalType = "offer" | "answer" | "ice";

export type MeetPeerSignalEnvelope = {
  v: 1;
  kind: typeof MEET_PEER_SIGNAL_KIND;
  /** Meet room id (`chat-…`). */
  room: string;
  /** Sender's Meet peer id. Checked against the Meet roster by the receiver. */
  from: string;
  /** Receiver's Meet peer id. Other tabs of the same user drop it. */
  to: string;
  type: MeetPeerSignalType;
  payload: unknown;
};

const TYPES = new Set<MeetPeerSignalType>(["offer", "answer", "ice"]);

export function parseMeetPeerSignal(raw: string): MeetPeerSignalEnvelope | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  if (row.v !== 1 || row.kind !== MEET_PEER_SIGNAL_KIND) return null;
  for (const key of ["room", "from", "to"] as const) {
    if (typeof row[key] !== "string" || row[key] === "") return null;
  }
  if (typeof row.type !== "string" || !TYPES.has(row.type as MeetPeerSignalType)) return null;
  if (row.payload === undefined) return null;
  return {
    v: 1,
    kind: MEET_PEER_SIGNAL_KIND,
    room: row.room as string,
    from: row.from as string,
    to: row.to as string,
    type: row.type as MeetPeerSignalType,
    payload: row.payload,
  };
}

export type MeetPeerSignalListener = (
  fromUsername: string,
  fromPrincipalPeerId: string,
  envelope: MeetPeerSignalEnvelope,
) => void;

/** Spike counters, read by the harness through `window.__wgwPeerSignalStats`. */
export type MeetPeerSignalStats = {
  sentDc: number;
  sentHttp: number;
  receivedDc: number;
  rejected: number;
  fallbacks: number;
  dedupedOffers: number;
};

export function peerSignalStats(): MeetPeerSignalStats {
  const host = globalThis as typeof globalThis & { __wgwPeerSignalStats?: MeetPeerSignalStats };
  host.__wgwPeerSignalStats ??= {
    sentDc: 0,
    sentHttp: 0,
    receivedDc: 0,
    rejected: 0,
    fallbacks: 0,
    dedupedOffers: 0,
  };
  return host.__wgwPeerSignalStats;
}

/** Spike flag. Off = today's behaviour, so one build measures before and after. */
export function peerSignalEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("wgw.spike.meetPeerSignal") === "1";
  } catch {
    return false;
  }
}

/** Spike flag for A2: media state to a newly connected peer over the call data channel. */
export function mediaStateOnDcEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("wgw.spike.meetMediaDc") === "1";
  } catch {
    return false;
  }
}
