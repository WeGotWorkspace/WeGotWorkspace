import { FrameReassembler, ingestDataChannelData } from "@/lib/rtc/session/data-channel-frames";

/**
 * Negotiated Meet chat channel. Both sides open it when the peer connection
 * is created. Id 2 is reserved for a future unreliable channel and is not opened.
 */

export const MEET_DATA_CHANNEL_LABEL = "meet";
export const MEET_DATA_CHANNEL_ID = 1;
export const MEET_UNRELIABLE_DATA_CHANNEL_ID = 2;

export const MEET_DATA_CHANNEL_INIT: RTCDataChannelInit = {
  negotiated: true,
  id: MEET_DATA_CHANNEL_ID,
  ordered: true,
};

/** Reserved for larger calls (#580). They are ignored, not handled. `view` is not one of them. */
const IGNORED_MEET_DC_TYPES = new Set(["vad", "caps", "rank", "sig"]);

/** Same alphabet the room echo accepts, so the channel ULID fits either path. */
const MEET_DC_CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type MeetDcChat = {
  id: string;
  text: string;
  ts: number;
};

export function meetDcChatFrame(message: MeetDcChat): {
  t: "chat";
  id: string;
  text: string;
  ts: number;
} {
  return { t: "chat", id: message.id, text: message.text, ts: message.ts };
}

/** A poke asks the receiver to poll sooner. It carries no command and no authority. */
export const MEET_DC_POKE_TYPE = "poke";

export function meetDcPokeFrame(): { t: "poke"; v: 1 } {
  return { t: MEET_DC_POKE_TYPE, v: 1 };
}

export function isMeetDcPoke(raw: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.t === MEET_DC_POKE_TYPE && record.v === 1;
}

/**
 * How the receiver shows the sender it sends this frame to (#2463). One frame
 * describes one sender: the connection it travels on. `w` and `h` are CSS
 * pixels; they are read only when `on` is true.
 */
/**
 * A shown view. Optional, from viewers that send them (older senders ignore
 * them): `contain` when the tile letterboxes the camera (a share, or a
 * featured camera whose orientation differs from the tile) instead of
 * filling it; `maxH` and `maxFps` cap the rung and frame rate the viewer
 * can use (its device class, or a tile only partly in view).
 */
export type MeetDcShownView = {
  on: true;
  w: number;
  h: number;
  dpr: number;
  feat: boolean;
  contain?: boolean;
  maxH?: number;
  maxFps?: number;
};

export type MeetDcView = { on: false } | MeetDcShownView;

export const MEET_DC_VIEW_TYPE = "view";

/** A longer frame is dropped before `JSON.parse`. */
export const MEET_DC_VIEW_MAX_BYTES = 256;

export const MEET_DC_VIEW_SIZE_MAX = 8192;
export const MEET_DC_VIEW_DPR_MIN = 0.5;
export const MEET_DC_VIEW_DPR_MAX = 4;

export type MeetDcViewFrame = { t: "view"; v: 1; on: boolean } & Partial<{
  w: number;
  h: number;
  dpr: number;
  feat: boolean;
  contain: boolean;
  maxH: number;
  maxFps: number;
}>;

export const MEET_DC_VIEW_FPS_MAX = 60;

export function meetDcViewFrame(view: MeetDcView): MeetDcViewFrame {
  if (!view.on) return { t: MEET_DC_VIEW_TYPE, v: 1, on: false };
  return {
    t: MEET_DC_VIEW_TYPE,
    v: 1,
    on: true,
    w: view.w,
    h: view.h,
    dpr: view.dpr,
    feat: view.feat,
    ...(view.contain ? { contain: true } : {}),
    ...(view.maxH !== undefined ? { maxH: view.maxH } : {}),
    ...(view.maxFps !== undefined ? { maxFps: view.maxFps } : {}),
  };
}

function isViewSize(value: unknown): value is number {
  return (
    Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MEET_DC_VIEW_SIZE_MAX
  );
}

function isViewDpr(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= MEET_DC_VIEW_DPR_MIN &&
    value <= MEET_DC_VIEW_DPR_MAX
  );
}

/**
 * Parse a `view` frame. Like chat, the sender is the connection the bytes
 * arrived on: no peer field is read. Anything invalid returns null, and the
 * caller keeps the last valid hint for that connection.
 */
export function parseMeetDcView(raw: string): MeetDcView | null {
  if (raw.length > MEET_DC_VIEW_MAX_BYTES) return null;
  if (new TextEncoder().encode(raw).length > MEET_DC_VIEW_MAX_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.t !== MEET_DC_VIEW_TYPE || record.v !== 1) return null;
  return parseMeetDcViewBody(record);
}

/**
 * The fields of one view (`on`, `w`, `h`, `dpr`, `feat`), without type or
 * version. Shared by the `view` frame and frames that carry views (#2562).
 */
export function parseMeetDcViewBody(record: Record<string, unknown>): MeetDcView | null {
  if (record.on === false) return { on: false };
  if (record.on !== true) return null;
  if (!isViewSize(record.w) || !isViewSize(record.h) || !isViewDpr(record.dpr)) return null;
  if (record.feat !== undefined && typeof record.feat !== "boolean") return null;
  if (record.contain !== undefined && typeof record.contain !== "boolean") return null;
  if (record.maxH !== undefined && !isViewSize(record.maxH)) return null;
  const maxFps = record.maxFps;
  if (
    maxFps !== undefined &&
    !(
      typeof maxFps === "number" &&
      Number.isInteger(maxFps) &&
      maxFps >= 1 &&
      maxFps <= MEET_DC_VIEW_FPS_MAX
    )
  )
    return null;
  return {
    on: true,
    w: record.w,
    h: record.h,
    dpr: record.dpr,
    feat: record.feat === true,
    ...(record.contain === true ? { contain: true } : {}),
    ...(record.maxH !== undefined ? { maxH: record.maxH as number } : {}),
    ...(maxFps !== undefined ? { maxFps: maxFps as number } : {}),
  };
}

/**
 * Parse one data-channel payload. The sender is the connection the bytes
 * arrived on — a `from` or `name` field in the JSON is never returned.
 * Unknown types, including `vad`, `caps`, `rank`, and `sig`, are ignored.
 */
export function parseMeetDcMessage(raw: string): MeetDcChat | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.t !== "string") return null;
  if (IGNORED_MEET_DC_TYPES.has(record.t) || record.t !== "chat") return null;
  if (typeof record.id !== "string" || !MEET_DC_CLIENT_ID.test(record.id)) return null;
  if (typeof record.text !== "string") return null;
  if (typeof record.ts !== "number" || !Number.isFinite(record.ts)) return null;
  return { id: record.id, text: record.text, ts: record.ts };
}

/**
 * Both the offerer and the answerer call this while the peer connection is
 * built. `onOpen` fires once the channel can carry frames (also after a
 * reconnect, which builds a new channel), so a receiver can send its view.
 */
export function openMeetDataChannel(
  pc: RTCPeerConnection,
  onText: (data: string) => void,
  onOpen?: () => void,
): RTCDataChannel {
  const channel = pc.createDataChannel(MEET_DATA_CHANNEL_LABEL, MEET_DATA_CHANNEL_INIT);
  const reassembler = new FrameReassembler();
  channel.binaryType = "arraybuffer";
  if (onOpen) channel.onopen = () => onOpen();
  channel.onmessage = (event) => {
    const decoded = ingestDataChannelData(reassembler, MEET_DATA_CHANNEL_LABEL, event.data);
    if (!decoded) return;
    onText(decoded.json);
  };
  return channel;
}
