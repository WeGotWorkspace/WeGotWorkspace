// The speaker's one encoder (spike #2567). One rung, sized to what viewers show.
// Output frames carry seq, the frame they depend on (ref), temporal layer and capture time.

import { CODECS, NO_REF } from "./wire.js";

export async function makeEncoder(
  { codec = "vp8", width = 960, height = 540, bitrate = 1_200_000, layers = "L1T3" },
  onFrame,
) {
  const cfg = { codec, width, height, bitrate, framerate: 30, latencyMode: "realtime" };
  if (codec.startsWith("avc1")) cfg.avc = { format: "annexb" };
  let scalability = null;
  for (const mode of [layers, "L1T2"]) {
    if (!mode) continue;
    const s = await VideoEncoder.isConfigSupported({ ...cfg, scalabilityMode: mode }).catch(
      () => ({}),
    );
    if (s.supported) {
      scalability = mode;
      break;
    }
  }
  if (scalability) cfg.scalabilityMode = scalability;
  const codecId = CODECS.indexOf(codec);
  const capture = new Map(); // frame timestamp -> wall ms
  let seq = 0;
  const lastOfLayer = [NO_REF, NO_REF, NO_REF];
  let forceKey = true;
  let keyAskedAt = -1e9;
  let keyPendingSince = 0;
  const stats = {
    tl: [0, 0, 0],
    in: 0,
    out: 0,
    keys: 0,
    keyForced: 0,
    bytes: 0,
    encodeMs: 0,
    dropped: 0,
    maxQueue: 0,
    errors: 0,
  };
  const sentAt = new Map();
  const enc = new VideoEncoder({
    output(chunk, meta) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const t0 = sentAt.get(chunk.timestamp);
      if (t0 !== undefined) stats.encodeMs += performance.now() - t0;
      sentAt.delete(chunk.timestamp);
      const key = chunk.type === "key";
      const tl = key ? 0 : (meta?.svc?.temporalLayerId ?? 0);
      // A frame depends on the last frame of a lower layer (T0 on the last T0).
      const ref = key
        ? NO_REF
        : tl === 0
          ? lastOfLayer[0]
          : Math.max(...lastOfLayer.slice(0, tl).filter((x) => x !== NO_REF), 0);
      seq += 1;
      if (key) {
        lastOfLayer.fill(NO_REF);
        stats.keys++;
        keyPendingSince = 0;
      }
      lastOfLayer[tl] = seq;
      for (let l = tl + 1; l < 3; l++) lastOfLayer[l] = NO_REF;
      stats.out++;
      stats.tl[tl]++;
      stats.bytes += data.byteLength;
      const wall = capture.get(chunk.timestamp) ?? performance.timeOrigin + performance.now();
      capture.delete(chunk.timestamp);
      onFrame({
        seq,
        ref,
        key,
        tl,
        codec: codecId,
        capture: wall,
        data,
        decoderConfig: meta?.decoderConfig,
      });
    },
    error(e) {
      stats.errors++;
      console.error("encoder", e);
    },
  });
  enc.configure(cfg);
  return {
    cfg,
    stats,
    /** Ask for a keyframe; several asks within 300 ms make one keyframe. */
    requestKey() {
      const now = performance.now();
      if (now - keyAskedAt < 300) return;
      keyAskedAt = now;
      forceKey = true;
    },
    encode(frame, wall) {
      stats.in++;
      stats.maxQueue = Math.max(stats.maxQueue, enc.encodeQueueSize);
      if (enc.encodeQueueSize > 2) {
        // The encoder is behind: drop at the source rather than build delay.
        stats.dropped++;
        frame.close();
        return;
      }
      capture.set(frame.timestamp, wall);
      sentAt.set(frame.timestamp, performance.now());
      // A requested keyframe can be dropped by realtime rate control (seen in phase 1):
      // keep asking until one comes out.
      const key = forceKey || (keyPendingSince && performance.now() - keyPendingSince > 200);
      if (key) {
        stats.keyForced++;
        if (!keyPendingSince) keyPendingSince = performance.now();
      }
      forceKey = false;
      enc.encode(frame, { keyFrame: !!key });
      frame.close();
      if (capture.size > 120) capture.clear();
    },
    close() {
      enc.close();
    },
  };
}
