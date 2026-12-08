import { framesMainCaptureSupport, pickFramesCapturePath } from "@/lib/rtc/frames/frames-capture";
import { probeFramesDecodable, probeFramesEncodable } from "@/lib/rtc/frames/frames-codec-probe";
import {
  createFramesCodecWorker,
  FramesDecodeClient,
  type FramesWorkerPort,
} from "@/lib/rtc/frames/frames-decode-client";
import { FramesEncodeClient } from "@/lib/rtc/frames/frames-encode-client";
import { detectFramesRenderEnv, pickFramesRenderPath } from "@/lib/rtc/frames/frames-render";
import { FramesVideoIn } from "@/lib/rtc/frames/frames-video-in";
import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";
import type { MeetFramesCodecs } from "@/meet-core/src/meet-relay-frames-carrier";

/** A probe of the codec worker that never answers counts as "no". */
const PROBE_TIMEOUT_MS = 3000;

/**
 * Until the codec choice (#2637) is wired, every sender sends VP8: every
 * receiver decodes it (`FRAMES_CODEC_TUNING.alwaysDecoded`), so a relay's
 * whole subtree can always show what it copies.
 */
const SEND_CODEC: FramesCodecId = 0;

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), PROBE_TIMEOUT_MS);
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * The browser's frames codecs for the relay tree's frames carrier (#2634):
 * one codec worker per call, probed once. Null where this browser has no
 * WebCodecs at all: it sends no `frames-cap {ok: true}` and stays on direct
 * video (and the RTP tree).
 */
export async function createBrowserFramesCodecs(): Promise<MeetFramesCodecs | null> {
  const decodes = typeof VideoDecoder === "function";
  const encodes = typeof VideoEncoder === "function";
  if ((!decodes && !encodes) || typeof Worker !== "function") return null;
  let worker: Worker;
  try {
    worker = createFramesCodecWorker();
  } catch {
    return null;
  }
  const decodeClient = new FramesDecodeClient(worker as unknown as FramesWorkerPort);
  const encodeClient = new FramesEncodeClient(worker);
  const [workerGenerator, workerProcessor, dec, encodable] = await Promise.all([
    withTimeout(decodeClient.probe(), false),
    withTimeout(encodeClient.probeWorkerCapture(), false),
    decodes ? withTimeout(probeFramesDecodable(), [SEND_CODEC]) : Promise.resolve([]),
    encodes ? withTimeout(probeFramesEncodable(), []) : Promise.resolve([]),
  ]);
  const renderPath = decodes ? pickFramesRenderPath(detectFramesRenderEnv(workerGenerator)) : null;
  const capturePath = pickFramesCapturePath(framesMainCaptureSupport(workerProcessor));
  const canSend = encodes && capturePath !== null && encodable.includes(SEND_CODEC);
  return {
    cap: { ok: renderPath !== null, dec },
    openEncoder:
      canSend && capturePath
        ? ({ onFrame, onStop }) => {
            const stream = encodeClient.open({ codec: SEND_CODEC, onFrame, onStop });
            return {
              attach: (track) => stream.attach(track, capturePath),
              requestKey: () => stream.requestKey(),
              stop: () => stream.stop(),
            };
          }
        : null,
    openVideoIn: renderPath
      ? ({ idx, sendControl, onFailed }) =>
          new FramesVideoIn({
            client: decodeClient,
            path: renderPath,
            idx,
            sendControl,
            now: () => Date.now(),
            onFailed: () => onFailed(),
          })
      : null,
    close: () => {
      encodeClient.close();
      decodeClient.terminate();
    },
  };
}
