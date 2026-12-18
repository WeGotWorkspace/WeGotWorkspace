import { framesMainCaptureSupport, pickFramesCapturePath } from "@/lib/rtc/frames/frames-capture";
import { probeFramesDecodable, probeFramesEncodable } from "@/lib/rtc/frames/frames-codec-probe";
import { createFramesCodecSender } from "@/lib/rtc/frames/frames-codec-sender";
import {
  createFramesCodecWorker,
  FramesDecodeClient,
  type FramesWorkerPort,
} from "@/lib/rtc/frames/frames-decode-client";
import { FramesEncodeClient } from "@/lib/rtc/frames/frames-encode-client";
import { detectFramesRenderEnv, pickFramesRenderPath } from "@/lib/rtc/frames/frames-render";
import { FramesVideoIn } from "@/lib/rtc/frames/frames-video-in";
import {
  framesCanTransferChannels,
  FramesWorkerLinksClient,
  type FramesLinksPort,
} from "@/lib/rtc/frames/frames-worker-links-client";
import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";
import type { MeetFramesCodecs } from "@/meet-core/src/meet-frames-adapters";
import { browserWeakDevice } from "@/meet-core/src/meet-relay-stats";

/** A probe of the codec worker that never answers counts as "no". */
const PROBE_TIMEOUT_MS = 3000;

/** Every receiver decodes VP8 (`FRAMES_CODEC_TUNING.alwaysDecoded`): the fallback of a probe. */
const ALWAYS_DECODED: FramesCodecId = 0;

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
  // The call's frame channels go to the worker where the browser transfers them (#2807).
  const port = worker as unknown as FramesLinksPort;
  const links =
    decodes && framesCanTransferChannels(port) ? new FramesWorkerLinksClient(port) : null;
  const [workerGenerator, workerProcessor, dec, encodable] = await Promise.all([
    withTimeout(decodeClient.probe(), false),
    withTimeout(encodeClient.probeWorkerCapture(), false),
    decodes ? withTimeout(probeFramesDecodable(), [ALWAYS_DECODED]) : Promise.resolve([]),
    encodes ? withTimeout(probeFramesEncodable(), []) : Promise.resolve([]),
  ]);
  const renderPath = decodes ? pickFramesRenderPath(detectFramesRenderEnv(workerGenerator)) : null;
  const capturePath = pickFramesCapturePath(framesMainCaptureSupport(workerProcessor));
  // The codec choice (#2637) picks among what this browser encodes, for whoever receives.
  const canSend = encodes && capturePath !== null && encodable.length > 0;
  return {
    cap: { ok: renderPath !== null, dec },
    openEncoder:
      canSend && capturePath
        ? (step, { onFrame, onStop, onSmallStop }, share) => {
            const stream = encodeClient.open({
              codec: step.codec,
              maxWidth: step.width,
              maxHeight: step.height,
              ...(!share && step.bitrate !== undefined && { bitrate: step.bitrate }),
              ...(share && {
                rung: share.rung,
                bitrate: share.bitrate,
                framerate: share.framerate,
                contentHint: share.contentHint,
                repeatIdleMs: share.repeatIdleMs,
              }),
              onFrame,
              onStop,
              onSmallStop,
            });
            return {
              attach: (track) => stream.attach(track, capturePath),
              requestKey: (rung) => stream.requestKey(rung),
              setStep: (next) => stream.setStep(next),
              setSmall: (on) => stream.setSmall(on),
              input: () =>
                stream
                  .stats()
                  .then((stats) =>
                    stats ? { framesIn: stats.framesIn, dropped: stats.dropped } : null,
                  ),
              stop: () => stream.stop(),
            };
          }
        : null,
    // A phone's camera on Chromium prefers VP8 (#2961); a share brings its own tuning.
    openSender: (hooks, tuning) =>
      createFramesCodecSender({
        encodable,
        ...hooks,
        tuning,
        weakDevice: !tuning && browserWeakDevice(),
      }),
    openVideoIn: renderPath
      ? ({ idx, rung, sendControl, onFailed, workerLink }) =>
          new FramesVideoIn({
            client: decodeClient,
            path: renderPath,
            idx,
            rung,
            sendControl,
            now: () => Date.now(),
            onFailed: () => onFailed(),
            workerPath:
              links && workerLink !== undefined
                ? (slot, first) => links.videoInPath(slot, workerLink, first)
                : undefined,
          })
      : null,
    links,
    close: () => {
      links?.close();
      encodeClient.close();
      decodeClient.terminate();
    },
  };
}
