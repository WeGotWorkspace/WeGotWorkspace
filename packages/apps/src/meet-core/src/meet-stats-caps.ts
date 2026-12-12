// What this browser can do for video, once per call (real-device measurement,
// #2630): WebCodecs encoders and decoders with and without hardware, the RTP
// decode answer the codec choice reads, and the frames pieces (capture,
// render, worker transfers) with what each falls back to. Part of the stats
// beacon's summary; tuning builds only.
import {
  framesMainCaptureSupport,
  pickFramesCapturePath,
  type FramesCapturePath,
} from "@/lib/rtc/frames/frames-capture";
import {
  detectFramesRenderEnv,
  pickFramesRenderPath,
  type FramesRenderPath,
} from "@/lib/rtc/frames/frames-render";

export type MeetStatsCodecCaps = {
  /** VideoEncoder.isConfigSupported at 1280×720 30 fps: hardware only, software only. */
  encHw: boolean | null;
  encSw: boolean | null;
  /** VideoDecoder.isConfigSupported: hardware only, any. */
  decHw: boolean | null;
  dec: boolean | null;
  /** mediaCapabilities.decodingInfo({ type: "webrtc" }): supported, powerEfficient. */
  rtpDec: [boolean, boolean] | null;
  /** mediaCapabilities.encodingInfo({ type: "webrtc" }): supported, powerEfficient. */
  rtpEnc: [boolean, boolean] | null;
};

export type MeetStatsCaps = {
  /** The frames paths this browser would take (page answers plus the worker probe's). */
  frames: { capture: FramesCapturePath | null; render: FramesRenderPath | null };
  codecs: Record<string, MeetStatsCodecCaps>;
  page: {
    trackProcessor: boolean;
    videoTrackGenerator: boolean;
    mediaStreamTrackGenerator: boolean;
    rtpScriptTransform: boolean;
    videoFrameCallback: boolean;
    cores: number | null;
    memoryGb: number | null;
  };
  /** In a dedicated worker; null when no worker could start here. */
  worker: {
    trackProcessor: boolean;
    videoTrackGenerator: boolean;
    videoEncoder: boolean;
    trackTransfer: boolean;
    dataChannelTransfer: boolean;
    error: string | null;
  } | null;
};

const CODECS: Record<string, string> = {
  vp8: "vp8",
  vp9: "vp09.00.10.08",
  avc: "avc1.42E01F",
  hevc: "hvc1.1.6.L93.B0",
  av1: "av01.0.04M.08",
};

const RTP_TYPES: Record<string, string> = {
  vp8: "video/VP8",
  vp9: "video/VP9",
  avc: "video/H264",
  hevc: "video/H265",
  av1: "video/AV1",
};

async function supported(run: () => Promise<{ supported?: boolean }>): Promise<boolean | null> {
  try {
    return Boolean((await run()).supported);
  } catch {
    return null;
  }
}

async function codecCaps(name: string, codec: string): Promise<MeetStatsCodecCaps> {
  const encoder = globalThis.VideoEncoder;
  const decoder = globalThis.VideoDecoder;
  const enc = (hardwareAcceleration: HardwareAcceleration) =>
    encoder
      ? supported(() =>
          encoder.isConfigSupported({
            codec,
            width: 1280,
            height: 720,
            bitrate: 1_500_000,
            framerate: 30,
            hardwareAcceleration,
            ...(codec.startsWith("avc") && { avc: { format: "annexb" as const } }),
          }),
        )
      : Promise.resolve(null);
  const dec = (hardwareAcceleration: HardwareAcceleration) =>
    decoder
      ? supported(() =>
          decoder.isConfigSupported({
            codec,
            codedWidth: 1280,
            codedHeight: 720,
            hardwareAcceleration,
          }),
        )
      : Promise.resolve(null);
  const capabilities = globalThis.navigator?.mediaCapabilities;
  const video = {
    contentType: RTP_TYPES[name] ?? "",
    width: 1280,
    height: 720,
    bitrate: 1_500_000,
    framerate: 30,
  };
  const rtp = async (kind: "decode" | "encode"): Promise<[boolean, boolean] | null> => {
    if (!capabilities) return null;
    try {
      const info =
        kind === "decode"
          ? await capabilities.decodingInfo({ type: "webrtc", video })
          : await capabilities.encodingInfo({ type: "webrtc", video });
      return [info.supported, info.powerEfficient];
    } catch {
      return null;
    }
  };
  return {
    encHw: await enc("prefer-hardware"),
    encSw: await enc("prefer-software"),
    decHw: await dec("prefer-hardware"),
    dec: await dec("no-preference"),
    rtpDec: await rtp("decode"),
    rtpEnc: await rtp("encode"),
  };
}

/** Runs in a blob worker: which frames pieces exist there, and what transfers in. */
function workerProbeSource(): string {
  return `
    self.onmessage = (event) => {
      const data = event.data || {};
      self.postMessage({
        trackProcessor: typeof self.MediaStreamTrackProcessor === "function",
        videoTrackGenerator: typeof self.VideoTrackGenerator === "function",
        videoEncoder: typeof self.VideoEncoder === "function",
        trackTransfer: Boolean(data.track),
        dataChannelTransfer: Boolean(data.channel),
        error: null,
      });
    };`;
}

async function workerCaps(): Promise<MeetStatsCaps["worker"]> {
  if (typeof Worker !== "function") return null;
  let url = "";
  let worker: Worker | null = null;
  let pc: RTCPeerConnection | null = null;
  try {
    url = URL.createObjectURL(new Blob([workerProbeSource()], { type: "text/javascript" }));
    worker = new Worker(url);
    const reply = new Promise<MeetStatsCaps["worker"]>((resolve) => {
      worker!.onmessage = (event) => resolve(event.data as MeetStatsCaps["worker"]);
      worker!.onerror = () => resolve(null);
      setTimeout(() => resolve(null), 3_000);
    });
    // A track and a data channel to transfer (no media flows; the track is a canvas's).
    let trackError = "";
    let channelError = "";
    let trackSent = false;
    let channelSent = false;
    try {
      const canvas = document.createElement("canvas");
      const track = canvas.captureStream?.(1).getVideoTracks()[0];
      if (track) {
        worker.postMessage({ track }, [track as unknown as Transferable]);
        trackSent = true;
      }
    } catch (error) {
      trackError = String(error);
    }
    try {
      pc = new RTCPeerConnection();
      const channel = pc.createDataChannel("probe");
      worker.postMessage({ channel }, [channel as unknown as Transferable]);
      channelSent = true;
    } catch (error) {
      channelError = String(error);
    }
    // The worker answers the first message that arrives; transfers that threw were never sent.
    worker.postMessage({});
    const result = await reply;
    if (!result) return null;
    return {
      ...result,
      trackTransfer: trackSent && trackError === "",
      dataChannelTransfer: channelSent && channelError === "",
      error: [trackError, channelError].filter(Boolean).join("; ") || null,
    };
  } catch (error) {
    return {
      trackProcessor: false,
      videoTrackGenerator: false,
      videoEncoder: false,
      trackTransfer: false,
      dataChannelTransfer: false,
      error: String(error),
    };
  } finally {
    worker?.terminate();
    pc?.close();
    if (url) URL.revokeObjectURL(url);
  }
}

export async function probeMeetStatsCaps(): Promise<MeetStatsCaps> {
  const codecs: Record<string, MeetStatsCodecCaps> = {};
  for (const [name, codec] of Object.entries(CODECS)) codecs[name] = await codecCaps(name, codec);
  const g = globalThis as Record<string, unknown>;
  const worker = await workerCaps();
  return {
    frames: {
      capture: pickFramesCapturePath(framesMainCaptureSupport(worker?.trackProcessor ?? false)),
      render: pickFramesRenderPath(detectFramesRenderEnv(worker?.videoTrackGenerator ?? false)),
    },
    codecs,
    page: {
      trackProcessor: typeof g.MediaStreamTrackProcessor === "function",
      videoTrackGenerator: typeof g.VideoTrackGenerator === "function",
      mediaStreamTrackGenerator: typeof g.MediaStreamTrackGenerator === "function",
      rtpScriptTransform: typeof g.RTCRtpScriptTransform === "function",
      videoFrameCallback:
        typeof HTMLVideoElement !== "undefined" &&
        "requestVideoFrameCallback" in HTMLVideoElement.prototype,
      cores: globalThis.navigator?.hardwareConcurrency ?? null,
      memoryGb:
        (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? null,
    },
    worker,
  };
}
