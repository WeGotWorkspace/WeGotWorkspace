import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { isFramesCodecId, type FramesCodecId } from "@/lib/rtc/frames/frames-wire";
import { parseMeetDcViewBody, type MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { isRelayPriority, type RelayPriority } from "@/lib/rtc/session/relay-priority";

/**
 * Relay tree frames on the Meet data channel (#2562, spec
 * `.agents/specs/2561-meet-relay-tree/`). Same rules as `view`: `v` is 1, the
 * sender is the connection the bytes arrived on (no sender field is read),
 * invalid frames are dropped, unknown fields are dropped, and each type has a
 * raw byte limit checked before `JSON.parse`. Old clients ignore these types.
 */

/** Children one relay serves at most (F). A plan naming more is dropped whole. */
export const MEET_RELAY_MAX_KIDS = 6;

export const MEET_RELAY_FRAME_LIMITS = {
  "relay-cap": 64,
  "relay-slot": 64,
  "relay-plan": 1024,
  "relay-via": 128,
  "relay-ok": 128,
  "relay-direct": 128,
  "relay-health": 96,
  "relay-prio": 64,
} as const;

export type MeetRelayFrameType = keyof typeof MEET_RELAY_FRAME_LIMITS;

export type MeetRelayDirectWhy = "stall" | "link" | "start";

export type MeetRelayLimitation = "none" | "cpu" | "bandwidth" | "other";

export type MeetRelayFrame =
  | { t: "relay-cap"; ok: boolean }
  | { t: "relay-slot"; mid: string }
  /**
   * `c: "frames"`: the sender sends its camera as encoded frames, and the
   * relay copies them to the children (#2634); without it, the relay forwards
   * the RTP track on its relay slot (#2562). Older relays ignore `c`, and only
   * a relay with open frame channels is planned in frames mode.
   */
  | { t: "relay-plan"; kids: Record<string, MeetDcView>; up: number; c?: "frames" }
  | { t: "relay-via"; relay: string | null }
  /** A child receives `relay`'s frames for this sender. */
  | { t: "relay-ok"; relay: string }
  /** A child went back to direct video from `sender` (the tree's camera owner). */
  | { t: "relay-direct"; why: MeetRelayDirectWhy; sender: string }
  | { t: "relay-health"; lim: MeetRelayLimitation; enc: number }
  /**
   * A sender's priority for relay capacity (#2816), to every remote. A relay
   * that serves a lower one gives way to it. Older relays ignore the type; a
   * sender that never sent one counts as 0.
   */
  | { t: "relay-prio"; p: RelayPriority };

/** Highest `enc` a health report may carry: one slot per link, with room to spare. */
const MEET_RELAY_HEALTH_ENC_MAX = 64;

/** Uplift a plan may announce, in bits per second. */
const MEET_RELAY_UP_MIN = 1;
const MEET_RELAY_UP_MAX = 10_000_000;

/** Call peer ids, as the Meet signaling policy accepts them. */
const PEER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A transceiver `mid` (RFC 8843 token); browsers use short numbers. */
const MID = /^[A-Za-z0-9_-]{1,16}$/;

const RELAY_TYPE = /"t"\s*:\s*"(relay-[a-z]+)"/;

const DIRECT_WHY: ReadonlySet<string> = new Set(["stall", "link", "start"]);
const LIMITATIONS: ReadonlySet<string> = new Set(["none", "cpu", "bandwidth", "other"]);

/** The wire object for a frame. */
export function meetRelayFrame(frame: MeetRelayFrame): MeetRelayFrame & { v: 1 } {
  return { ...frame, v: 1 };
}

/**
 * The relay type named in the text, without parsing it: a frame of this type
 * is dropped when invalid and never passed to chat. A quote inside a JSON
 * string is escaped, so chat text cannot name a type here.
 */
export function meetRelayFrameType(raw: string): MeetRelayFrameType | null {
  const type = RELAY_TYPE.exec(raw)?.[1];
  if (!type || !Object.hasOwn(MEET_RELAY_FRAME_LIMITS, type)) return null;
  return type as MeetRelayFrameType;
}

function withinBytes(raw: string, limit: number): boolean {
  if (raw.length > limit) return false;
  return new TextEncoder().encode(raw).length <= limit;
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

function isPeerId(value: unknown): value is string {
  return typeof value === "string" && PEER_ID.test(value);
}

/** One child view, with the `view` frame's own rules. */
function parseKidView(value: unknown): MeetDcView | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return parseMeetDcViewBody(value as Record<string, unknown>);
}

/** Children keyed by peer id, on an object without a prototype, so any id is an own key. */
function parseKids(value: unknown, selfId: string | undefined): Record<string, MeetDcView> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MEET_RELAY_MAX_KIDS) return null;
  const kids = Object.create(null) as Record<string, MeetDcView>;
  for (const [id, raw] of entries) {
    if (!PEER_ID.test(id) || id === selfId) continue;
    const view = parseKidView(raw);
    if (view) kids[id] = view;
  }
  return kids;
}

function parseBody(
  record: Record<string, unknown>,
  selfId: string | undefined,
): MeetRelayFrame | null {
  switch (record.t) {
    case "relay-cap":
      return typeof record.ok === "boolean" ? { t: "relay-cap", ok: record.ok } : null;
    case "relay-slot":
      return typeof record.mid === "string" && MID.test(record.mid)
        ? { t: "relay-slot", mid: record.mid }
        : null;
    case "relay-plan": {
      if (!isInteger(record.up, MEET_RELAY_UP_MIN, MEET_RELAY_UP_MAX)) return null;
      const kids = parseKids(record.kids, selfId);
      if (!kids) return null;
      return record.c === "frames"
        ? { t: "relay-plan", kids, up: record.up, c: "frames" }
        : { t: "relay-plan", kids, up: record.up };
    }
    case "relay-via":
      if (record.relay === null) return { t: "relay-via", relay: null };
      return isPeerId(record.relay) ? { t: "relay-via", relay: record.relay } : null;
    case "relay-ok":
      return isPeerId(record.relay) ? { t: "relay-ok", relay: record.relay } : null;
    case "relay-direct":
      if (!isPeerId(record.sender)) return null;
      return typeof record.why === "string" && DIRECT_WHY.has(record.why)
        ? { t: "relay-direct", why: record.why as MeetRelayDirectWhy, sender: record.sender }
        : null;
    case "relay-health":
      if (typeof record.lim !== "string" || !LIMITATIONS.has(record.lim)) return null;
      if (!isInteger(record.enc, 0, MEET_RELAY_HEALTH_ENC_MAX)) return null;
      return { t: "relay-health", lim: record.lim as MeetRelayLimitation, enc: record.enc };
    case "relay-prio":
      return isRelayPriority(record.p) ? { t: "relay-prio", p: record.p } : null;
    default:
      return null;
  }
}

/**
 * Parse a relay frame. `selfId` is the receiving peer: a plan never makes a
 * relay its own child. Returns null for anything else, including `view` and
 * chat, so the caller can try the other parsers.
 */
export function parseMeetRelayFrame(
  raw: string,
  opts?: { selfId?: string },
): MeetRelayFrame | null {
  const type = meetRelayFrameType(raw);
  if (type === null || !withinBytes(raw, MEET_RELAY_FRAME_LIMITS[type])) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || typeof record.t !== "string") return null;
  // The pre-parse limit came from the first `t` in the text; hold the parsed type to its own.
  if (!Object.hasOwn(MEET_RELAY_FRAME_LIMITS, record.t)) return null;
  if (!withinBytes(raw, MEET_RELAY_FRAME_LIMITS[record.t as MeetRelayFrameType])) return null;
  return parseBody(record, opts?.selfId);
}

/**
 * `frames-cap` (#2631, spec `.agents/specs/2630-meet-video-frames/`): this
 * client takes video as encoded frames, and decodes the codecs in `dec`.
 * Same rules as the relay frames: `v` is 1, a 128-byte raw limit before
 * `JSON.parse`, unknown fields dropped. Old clients ignore the type. Codec ids
 * outside this build's allow-list are left out, so a later client may list
 * one (AV1 is reserved as 2) without its frame being dropped.
 */
export const MEET_FRAMES_CAP_TYPE = "frames-cap";

export type MeetFramesCap = { ok: boolean; dec: FramesCodecId[] };

/** Codec ids one `frames-cap` may list, including ones this build does not know. */
const FRAMES_CAP_MAX_CODECS = 8;
const FRAMES_CAP_CODEC_MAX = 0xff;

const FRAMES_CAP_TYPE = /"t"\s*:\s*"frames-cap"/;

export function meetFramesCapFrame(cap: MeetFramesCap): {
  t: "frames-cap";
  v: 1;
  ok: boolean;
  dec: FramesCodecId[];
} {
  return { t: MEET_FRAMES_CAP_TYPE, v: 1, ok: cap.ok, dec: [...cap.dec] };
}

/** True when the text names `frames-cap`: such a frame never reaches chat, valid or not. */
export function isMeetFramesCapType(raw: string): boolean {
  return FRAMES_CAP_TYPE.test(raw);
}

export function parseMeetFramesCap(raw: string): MeetFramesCap | null {
  if (!isMeetFramesCapType(raw) || !withinBytes(raw, FRAMES_TUNING.capMaxBytes)) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.t !== MEET_FRAMES_CAP_TYPE || record.v !== 1) return null;
  if (typeof record.ok !== "boolean" || !Array.isArray(record.dec)) return null;
  if (record.dec.length > FRAMES_CAP_MAX_CODECS) return null;
  const dec: FramesCodecId[] = [];
  for (const id of record.dec) {
    if (!isInteger(id, 0, FRAMES_CAP_CODEC_MAX)) return null;
    if (isFramesCodecId(id) && !dec.includes(id)) dec.push(id);
  }
  return { ok: record.ok, dec };
}
