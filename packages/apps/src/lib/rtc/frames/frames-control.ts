import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { isFramesCodecId, type FramesCodecId, type FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * JSON control messages on `vctl` (#2631, spec "Wire format"). Same rules as
 * the `meet` channel frames: a raw size limit before `JSON.parse`, invalid
 * messages dropped, unknown fields dropped.
 */

export type FramesStreamKind = "camera" | "share";
/**
 * Which camera rung(s) of a sender the far side wants on this link (#2638).
 * A receiver asks for one; a relay asks for every rung one of its children
 * wants, so `"both"` when they differ.
 */
export type FramesRungWant = "main" | "small" | "both";

export type FramesControl =
  /** Maps stream index `idx` on this link to a sender. A relay names the original sender. */
  | {
      t: "stream";
      idx: number;
      sender: string;
      kind: FramesStreamKind;
      rung: FramesRung;
      codec: FramesCodecId;
      w: number;
      h: number;
    }
  /** Ask for a keyframe of stream `idx`. */
  | { t: "key"; idx: number }
  | { t: "ping"; a: number }
  | { t: "pong"; a: number; b: number }
  | { t: "rung"; sender: string; want: FramesRungWant }
  /**
   * Sent once when a link starts (#2729): this side reads `vctl` now. Anything
   * the far side sent before was lost (negotiated channels open on one side
   * before the other side made its own), so it announces its streams again.
   */
  | { t: "hello" };

/** Call peer ids, as the Meet signaling policy accepts them. */
const PEER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_STREAM = 0xff;
const MAX_RUNG = 2;
/** Coded size bounds of an announced stream. */
const MAX_CODED_SIZE = 8192;

function isInteger(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPeerId(value: unknown): value is string {
  return typeof value === "string" && PEER_ID.test(value);
}

function withinBytes(raw: string, limit: number): boolean {
  if (raw.length > limit) return false;
  return new TextEncoder().encode(raw).length <= limit;
}

function parseStream(record: Record<string, unknown>): FramesControl | null {
  const { idx, sender, kind, rung, codec, w, h } = record;
  if (!isInteger(idx, 0, MAX_STREAM) || !isPeerId(sender)) return null;
  if (kind !== "camera" && kind !== "share") return null;
  if (!isInteger(rung, 0, MAX_RUNG) || !isFramesCodecId(codec)) return null;
  if (!isInteger(w, 1, MAX_CODED_SIZE) || !isInteger(h, 1, MAX_CODED_SIZE)) return null;
  return { t: "stream", idx, sender, kind, rung: rung as FramesRung, codec, w, h };
}

function parseBody(record: Record<string, unknown>): FramesControl | null {
  switch (record.t) {
    case "stream":
      return parseStream(record);
    case "key":
      return isInteger(record.idx, 0, MAX_STREAM) ? { t: "key", idx: record.idx } : null;
    case "ping":
      return isTime(record.a) ? { t: "ping", a: record.a } : null;
    case "pong":
      return isTime(record.a) && isTime(record.b) ? { t: "pong", a: record.a, b: record.b } : null;
    case "hello":
      return { t: "hello" };
    case "rung":
      if (!isPeerId(record.sender)) return null;
      return record.want === "main" || record.want === "small" || record.want === "both"
        ? { t: "rung", sender: record.sender, want: record.want }
        : null;
    default:
      return null;
  }
}

/** Parse one `vctl` message. Anything over 256 bytes, not JSON or invalid is null. */
export function parseFramesControl(raw: unknown): FramesControl | null {
  if (typeof raw !== "string" || !withinBytes(raw, FRAMES_TUNING.controlMaxBytes)) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return parseBody(value as Record<string, unknown>);
}

/** The wire text of a control message, with only its own fields. */
export function framesControlText(message: FramesControl): string {
  switch (message.t) {
    case "stream": {
      const { t, idx, sender, kind, rung, codec, w, h } = message;
      return JSON.stringify({ t, idx, sender, kind, rung, codec, w, h });
    }
    case "key":
      return JSON.stringify({ t: message.t, idx: message.idx });
    case "ping":
      return JSON.stringify({ t: message.t, a: message.a });
    case "pong":
      return JSON.stringify({ t: message.t, a: message.a, b: message.b });
    case "rung":
      return JSON.stringify({ t: message.t, sender: message.sender, want: message.want });
    case "hello":
      return JSON.stringify({ t: message.t });
  }
}
