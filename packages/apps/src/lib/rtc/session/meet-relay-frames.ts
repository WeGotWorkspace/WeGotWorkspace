import {
  MEET_DC_VIEW_DPR_MAX,
  MEET_DC_VIEW_DPR_MIN,
  MEET_DC_VIEW_SIZE_MAX,
  type MeetDcView,
} from "@/lib/rtc/session/meet-data-channel";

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
  "relay-ok": 32,
  "relay-direct": 64,
  "relay-health": 96,
} as const;

export type MeetRelayFrameType = keyof typeof MEET_RELAY_FRAME_LIMITS;

export type MeetRelayDirectWhy = "stall" | "link" | "start";

export type MeetRelayLimitation = "none" | "cpu" | "bandwidth" | "other";

export type MeetRelayFrame =
  | { t: "relay-cap"; ok: boolean }
  | { t: "relay-slot"; mid: string }
  | { t: "relay-plan"; kids: Record<string, MeetDcView>; up: number }
  | { t: "relay-via"; relay: string | null }
  | { t: "relay-ok" }
  | { t: "relay-direct"; why: MeetRelayDirectWhy }
  | { t: "relay-health"; lim: MeetRelayLimitation; enc: number };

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

function frameLimit(raw: string): number | null {
  const type = RELAY_TYPE.exec(raw)?.[1];
  if (!type || !(type in MEET_RELAY_FRAME_LIMITS)) return null;
  return MEET_RELAY_FRAME_LIMITS[type as MeetRelayFrameType];
}

function withinBytes(raw: string, limit: number): boolean {
  if (raw.length > limit) return false;
  return new TextEncoder().encode(raw).length <= limit;
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/** One child view, with the `view` frame's own ranges. */
function parseKidView(value: unknown): MeetDcView | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.on === false) return { on: false };
  if (record.on !== true) return null;
  const { w, h, dpr, feat } = record;
  if (!isInteger(w, 1, MEET_DC_VIEW_SIZE_MAX) || !isInteger(h, 1, MEET_DC_VIEW_SIZE_MAX)) {
    return null;
  }
  if (typeof dpr !== "number" || !Number.isFinite(dpr)) return null;
  if (dpr < MEET_DC_VIEW_DPR_MIN || dpr > MEET_DC_VIEW_DPR_MAX) return null;
  if (feat !== undefined && typeof feat !== "boolean") return null;
  return { on: true, w, h, dpr, feat: feat === true };
}

function parseKids(value: unknown, selfId: string | undefined): Record<string, MeetDcView> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MEET_RELAY_MAX_KIDS) return null;
  const kids: Record<string, MeetDcView> = {};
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
      return kids ? { t: "relay-plan", kids, up: record.up } : null;
    }
    case "relay-via":
      if (record.relay === null) return { t: "relay-via", relay: null };
      return typeof record.relay === "string" && PEER_ID.test(record.relay)
        ? { t: "relay-via", relay: record.relay }
        : null;
    case "relay-ok":
      return { t: "relay-ok" };
    case "relay-direct":
      return typeof record.why === "string" && DIRECT_WHY.has(record.why)
        ? { t: "relay-direct", why: record.why as MeetRelayDirectWhy }
        : null;
    case "relay-health":
      if (typeof record.lim !== "string" || !LIMITATIONS.has(record.lim)) return null;
      if (!isInteger(record.enc, 0, MEET_RELAY_HEALTH_ENC_MAX)) return null;
      return { t: "relay-health", lim: record.lim as MeetRelayLimitation, enc: record.enc };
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
  const limit = frameLimit(raw);
  if (limit === null || !withinBytes(raw, limit)) return null;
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
  if (!(record.t in MEET_RELAY_FRAME_LIMITS)) return null;
  if (!withinBytes(raw, MEET_RELAY_FRAME_LIMITS[record.t as MeetRelayFrameType])) return null;
  return parseBody(record, opts?.selfId);
}
