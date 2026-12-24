import type { FramesCostMemory, FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import { FRAMES_CODEC_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { FRAMES_CODECS, isFramesCodecId, type FramesCodecId } from "@/lib/rtc/frames/frames-wire";

/**
 * Browser probes for the codec choice (#2637, spec "Codec choice"): what this
 * client decodes power-efficiently (`frames-cap.dec`), what its encoder can
 * send, and the remembered encode cost per codec and size. The decisions on
 * top of these are pure, in `frames-codec-choice.ts`.
 */

type CodecTuning = typeof FRAMES_CODEC_TUNING;

/** RTP names of the allow-list, by codec id, for `decodingInfo({type: "webrtc"})`. */
const RTP_CONTENT_TYPES: Record<FramesCodecId, string> = { 0: "video/VP8", 1: "video/VP9" };

/** The part of `navigator.mediaCapabilities` the probe uses. */
export type FramesDecodeCapabilities = {
  decodingInfo(config: MediaDecodingConfiguration): Promise<MediaCapabilitiesDecodingInfo>;
};

/** The part of `VideoEncoder` the probe uses. */
export type FramesEncoderSupport = {
  isConfigSupported(config: VideoEncoderConfig): Promise<VideoEncoderSupport>;
};

async function decodesEfficiently(
  capabilities: FramesDecodeCapabilities,
  config: MediaDecodingConfiguration,
): Promise<boolean> {
  try {
    const info = await capabilities.decodingInfo(config);
    return info.supported && info.powerEfficient;
  } catch {
    return false;
  }
}

/**
 * `frames-cap.dec`: the codecs of this build this client decodes
 * power-efficiently at 540p and 30 fps, sorted by id. It asks as a WebRTC
 * receiver first, then as a WebM file. The always-decoded codecs (VP8) are
 * always in the list.
 */
export async function probeFramesDecodable(
  capabilities: FramesDecodeCapabilities | undefined = globalThis.navigator?.mediaCapabilities,
  tuning: CodecTuning = FRAMES_CODEC_TUNING,
): Promise<FramesCodecId[]> {
  const listed = new Set<FramesCodecId>(tuning.alwaysDecoded);
  if (capabilities) {
    const size = {
      ...tuning.mainSize,
      framerate: tuning.framerate,
      bitrate: tuning.probeBitrate,
    };
    for (const id of tuning.order) {
      if (listed.has(id)) continue;
      const efficient =
        (await decodesEfficiently(capabilities, {
          type: "webrtc",
          video: { contentType: RTP_CONTENT_TYPES[id], ...size },
        })) ||
        (await decodesEfficiently(capabilities, {
          type: "file",
          video: { contentType: `video/webm; codecs="${FRAMES_CODECS[id]}"`, ...size },
        }));
      if (efficient) listed.add(id);
    }
  }
  return [...listed].sort((a, b) => a - b);
}

/**
 * Codecs this client's encoder can send at the main rung, realtime. A codec
 * in `needsLayers` (VP9) counts only with `L1T3`; the others count without.
 */
export async function probeFramesEncodable(
  encoder: FramesEncoderSupport | undefined = globalThis.VideoEncoder,
  tuning: CodecTuning = FRAMES_CODEC_TUNING,
): Promise<FramesCodecId[]> {
  if (!encoder) return [];
  const encodable: FramesCodecId[] = [];
  for (const id of tuning.order) {
    const config: VideoEncoderConfig = {
      codec: FRAMES_CODECS[id],
      ...tuning.mainSize,
      framerate: tuning.framerate,
      bitrate: tuning.probeBitrate,
      latencyMode: "realtime",
    };
    if (tuning.needsLayers.includes(id)) config.scalabilityMode = "L1T3";
    try {
      if ((await encoder.isConfigSupported(config)).supported) encodable.push(id);
    } catch {
      // An invalid or unknown config throws; the codec is not encodable here.
    }
  }
  return encodable.sort((a, b) => a - b);
}

/** The part of `Storage` the cost memory uses. */
export type FramesCostStorage = Pick<Storage, "getItem" | "setItem">;

type CostEntry = { ms: number; at: number };

const COST_KEY = /^(\d+):(\d{1,5})x(\d{1,5})$/;
const MAX_COST_ENTRIES = 32;

function costKey(step: FramesSendStep): string {
  return `${step.codec}:${step.width}x${step.height}`;
}

function readCosts(storage: FramesCostStorage | null, key: string): Map<string, CostEntry> {
  const costs = new Map<string, CostEntry>();
  let raw: string | null = null;
  try {
    raw = storage?.getItem(key) ?? null;
  } catch {
    return costs;
  }
  if (!raw || raw.length > 4096) return costs;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return costs;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return costs;
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    const match = COST_KEY.exec(name);
    if (!match || !isFramesCodecId(Number(match[1]))) continue;
    if (!value || typeof value !== "object") continue;
    const { ms, at } = value as Record<string, unknown>;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) continue;
    if (typeof at !== "number" || !Number.isFinite(at)) continue;
    costs.set(name, { ms, at });
    if (costs.size >= MAX_COST_ENTRIES) break;
  }
  return costs;
}

function defaultStorage(): FramesCostStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Encode cost per codec and size on this device, in `localStorage`: only the
 * p90 in ms and when it was measured, no personal data. An entry older than
 * `costMemoryMs` counts as never measured. Storage errors (private mode,
 * quota, blocked) leave the memory empty; the gate then measures again.
 */
export function framesCostMemory(
  storage: FramesCostStorage | null = defaultStorage(),
  clock: () => number = Date.now,
  tuning: CodecTuning = FRAMES_CODEC_TUNING,
): FramesCostMemory {
  const costs = readCosts(storage, tuning.costStorageKey);
  return {
    get(step) {
      const entry = costs.get(costKey(step));
      if (!entry) return null;
      const age = clock() - entry.at;
      return age >= 0 && age < tuning.costMemoryMs ? entry.ms : null;
    },
    set(step, p90Ms) {
      if (!Number.isFinite(p90Ms) || p90Ms < 0) return;
      costs.set(costKey(step), { ms: Math.round(p90Ms * 100) / 100, at: clock() });
      try {
        storage?.setItem(tuning.costStorageKey, JSON.stringify(Object.fromEntries(costs)));
      } catch {
        // Quota or blocked storage: keep the value for this call only.
      }
    },
  };
}
