/**
 * The `fwd` frame (#2546): offer, answer and ICE of a pair without a link of its
 * own, carried through a peer both sides are already connected to, on the mesh's
 * own data channel. Spec `.agents/specs/2546-forwarded-signaling/` ("Wire format").
 *
 * - `send`: sender to sponsor. Never carries `from`: the sponsor takes the sender
 *   from the channel the frame arrived on.
 * - `deliver`: sponsor to receiver, with that `from`. Only a claim to the receiver,
 *   which checks it against its roster and the SDP against the roster `fp`.
 * - `nack`: sponsor to sender, so the pair falls back to PHP at once.
 */

export const FWD_FRAME_KIND = "fwd" as const;

/** A larger serialized frame is dropped before parsing (a video SDP is a few KB). */
export const FWD_MAX_BYTES = 32 * 1024;

export type FwdSignalType = "offer" | "answer" | "ice";

export type FwdNackReason = "budget" | "no-route" | "hold-timeout" | "too-large";

export type FwdSendFrame = {
  t: typeof FWD_FRAME_KIND;
  v: 1;
  op: "send";
  to: string;
  type: FwdSignalType;
  payload: unknown;
};

export type FwdDeliverFrame = {
  t: typeof FWD_FRAME_KIND;
  v: 1;
  op: "deliver";
  from: string;
  to: string;
  type: FwdSignalType;
  payload: unknown;
};

export type FwdNackFrame = {
  t: typeof FWD_FRAME_KIND;
  v: 1;
  op: "nack";
  to: string;
  reason: FwdNackReason;
};

export type FwdFrame = FwdSendFrame | FwdDeliverFrame | FwdNackFrame;

const TYPES = new Set<string>(["offer", "answer", "ice"]);

const REASONS = new Set<string>(["budget", "no-route", "hold-timeout", "too-large"]);

/** The peer id alphabet of every mesh room (`RtcSignalingPolicy::peerIdPattern`). */
const PEER_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * Frames of this kind are taken off the mesh channel before the app sees them,
 * matched on the decoded JSON's `t`. Messages without the text `"fwd"` skip the
 * parse, so the app's own traffic pays one substring scan.
 */
export function isFwdFrameText(raw: string): boolean {
  if (!raw.includes('"fwd"')) return false;
  try {
    const data = JSON.parse(raw) as unknown;
    return (
      typeof data === "object" && data !== null && (data as { t?: unknown }).t === FWD_FRAME_KIND
    );
  } catch {
    return false;
  }
}

export function isFwdSignalType(type: string): type is FwdSignalType {
  return TYPES.has(type);
}

/** UTF-8 size, exact only when it could be near the limit. */
export function fwdTooLarge(raw: string): boolean {
  if (raw.length > FWD_MAX_BYTES) return true;
  if (raw.length * 3 <= FWD_MAX_BYTES) return false;
  return new TextEncoder().encode(raw).byteLength > FWD_MAX_BYTES;
}

export function fwdSendFrame(to: string, type: FwdSignalType, payload: unknown): FwdSendFrame {
  return { t: FWD_FRAME_KIND, v: 1, op: "send", to, type, payload };
}

export function fwdDeliverFrame(from: string, frame: FwdSendFrame): FwdDeliverFrame {
  return {
    t: FWD_FRAME_KIND,
    v: 1,
    op: "deliver",
    from,
    to: frame.to,
    type: frame.type,
    payload: frame.payload,
  };
}

export function fwdNackFrame(to: string, reason: FwdNackReason): FwdNackFrame {
  return { t: FWD_FRAME_KIND, v: 1, op: "nack", to, reason };
}

function peerId(value: unknown): value is string {
  return typeof value === "string" && PEER_ID.test(value);
}

/** Parse one mesh-channel text; anything that is not a valid version-1 frame yields null. */
export function parseFwdFrame(raw: string): FwdFrame | null {
  if (fwdTooLarge(raw)) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  if (row.t !== FWD_FRAME_KIND || row.v !== 1 || !peerId(row.to)) return null;
  if (row.op === "nack") {
    if (typeof row.reason !== "string" || !REASONS.has(row.reason)) return null;
    return fwdNackFrame(row.to, row.reason as FwdNackReason);
  }
  if (typeof row.type !== "string" || !isFwdSignalType(row.type)) return null;
  if (row.payload === null || typeof row.payload !== "object") return null;
  if (row.op === "send") {
    // The sponsor stamps the sender itself; a sender that names one is not to be trusted.
    if ("from" in row) return null;
    return fwdSendFrame(row.to, row.type, row.payload);
  }
  if (row.op === "deliver") {
    if (!peerId(row.from)) return null;
    return {
      t: FWD_FRAME_KIND,
      v: 1,
      op: "deliver",
      from: row.from,
      to: row.to,
      type: row.type,
      payload: row.payload,
    };
  }
  return null;
}
