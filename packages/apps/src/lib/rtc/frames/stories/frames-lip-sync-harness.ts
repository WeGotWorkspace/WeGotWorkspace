import {
  FramesAudioSync,
  framesAudioExtraMs,
  framesSyncBrowser,
} from "@/lib/rtc/frames/frames-audio-sync";
import { FramesClock, framesPongText, framesWallNow } from "@/lib/rtc/frames/frames-clock";
import { parseFramesControl } from "@/lib/rtc/frames/frames-control";
import { FramesDecodeClient } from "@/lib/rtc/frames/frames-decode-client";
import { FramesReassembler } from "@/lib/rtc/frames/frames-reassembler";
import type { FramesReceiverStats } from "@/lib/rtc/frames/frames-receiver";
import { detectFramesRenderEnv, pickFramesRenderPath } from "@/lib/rtc/frames/frames-render";
import { framesPercentile, type FramesSyncReport } from "@/lib/rtc/frames/frames-sync";
import { FramesVideoIn } from "@/lib/rtc/frames/frames-video-in";
import {
  encodeFramePieces,
  FRAMES_NO_REF,
  type FramesFrameMeta,
  type FramesLayer,
} from "@/lib/rtc/frames/frames-wire";

/**
 * Lip sync measurement for the frames path (#2636), in one page with one
 * wall clock. Nothing of Meet is involved; the pieces are the real ones:
 *
 * - Two `RTCPeerConnection`s talk over loopback. Audio is a real WebRTC audio
 *   track (Opus, the browser's jitter buffer); video is a real `VideoEncoder`
 *   stream (VP8, `L1T3`) whose pieces travel over an unreliable data channel,
 *   through the reassembler and `FramesVideoIn` (receiver, codec worker with
 *   the sync, renderer), into a `<video>`.
 * - The "sender" side runs on a clock `SKEW` ms ahead: capture times and pong
 *   answers are on that clock, so the viewer must find the offset with
 *   `FramesClock` over a `vctl`-like channel.
 * - The probe, as in the relay tree measurement (#2562): the sender beeps for
 *   80 ms every 500 ms, and the frames captured during a beep are white. The
 *   viewer marks each beep's onset in the received audio (Web Audio analyser,
 *   polled every 2 ms) and the first white frame on screen
 *   (`requestVideoFrameCallback`, `expectedDisplayTime`). Each side's delay is
 *   taken from its own capture time, so the 33 ms frame interval does not
 *   blur the result: lip sync = video delay − audio delay; below zero, the
 *   picture runs ahead of the sound.
 * - Audio is timed where Web Audio sees it, without the sound card's output
 *   delay, so the sync gets the browser's stats correction but not
 *   `outputLatency` here. On a real device both count (#2640 measures them).
 *
 * `videoDelay` adds a delay to each video frame before it is sent, to make
 * video the slower one (as a relay hop under load would).
 */

export type LipSyncRunOptions = {
  video: HTMLVideoElement;
  /** Off: frames show as soon as they decode (the offset is never sent). */
  sync: boolean;
  durationMs: number;
  /** Extra one-way delay for video frame `seq`, ms. */
  videoDelay?: (seq: number) => number;
  /** Beeps before this are left out: the clock, stats and target settle first. */
  warmupMs?: number;
};

export type LipSyncRun = {
  sync: boolean;
  path: string;
  beeps: number;
  /** Per beep heard and seen after the warm-up: video delay − audio delay, ms. */
  lipSync: number[];
  audioDelay: number[];
  videoDelay: number[];
  /**
   * Per beep after the warm-up, whether or not its white frame was seen:
   * beep onset in Web Audio − beep start, ms. The per-browser audio
   * correction (#2640) is this minus `statsAudio`, so it does not need video.
   */
  heardAudio: number[];
  /** The audio delay the sync took from the stats, each poll after the warm-up, ms. */
  statsAudio: number[];
  median: number | null;
  /** Largest |lip sync| of the 90 % best beeps. */
  p90Abs: number | null;
  /** The sync's own view at the end. */
  report: FramesSyncReport | null;
  clockError: number | null;
  jitterBufferTarget: number | null;
  /** What went through: frames encoded, pieces in, frames decoded, flashes and onsets seen. */
  counts: {
    encoded: number;
    pieces: number;
    decoded: number;
    flashes: number;
    onsets: number;
    receiver: FramesReceiverStats;
  };
};

/** The sender's clock is this far ahead of the viewer's. */
const SKEW = 7_777.25;
const WIDTH = 320;
const HEIGHT = 180;
const BEEP_EVERY_MS = 500;
const BEEP_MS = 80;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Full SDP after ICE gathering, so no candidate can arrive before its description. */
async function gathered(pc: RTCPeerConnection): Promise<RTCSessionDescriptionInit> {
  if (pc.iceGatheringState !== "complete") {
    await new Promise<void>((resolve) => {
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") resolve();
      });
    });
  }
  return pc.localDescription as RTCSessionDescriptionInit;
}

async function connect(a: RTCPeerConnection, b: RTCPeerConnection): Promise<void> {
  await a.setLocalDescription(await a.createOffer());
  await b.setRemoteDescription(await gathered(a));
  await b.setLocalDescription(await b.createAnswer());
  await a.setRemoteDescription(await gathered(b));
}

function channels(pc: RTCPeerConnection) {
  return {
    control: pc.createDataChannel("vctl", { negotiated: true, id: 3 }),
    pieces: pc.createDataChannel("vdelta", {
      negotiated: true,
      id: 4,
      ordered: false,
      maxRetransmits: 0,
    }),
  };
}

async function opened(channel: RTCDataChannel): Promise<void> {
  if (channel.readyState === "open") return;
  await new Promise<void>((resolve) => channel.addEventListener("open", () => resolve()));
}

/** The sender: a beeping microphone and a camera whose frames are white during a beep. */
function startSender(onFrameCaptured: (capture: number, white: boolean) => void) {
  const audio = new AudioContext();
  void audio.resume().catch(() => {});
  const tone = audio.createOscillator();
  tone.frequency.value = 880;
  const gain = audio.createGain();
  gain.gain.value = 0;
  const out = audio.createMediaStreamDestination();
  tone.connect(gain).connect(out);
  tone.start();
  const beeps: number[] = [];
  let beepOn = false;
  const beepTimer = setInterval(() => {
    const now = framesWallNow();
    const on = now % BEEP_EVERY_MS < BEEP_MS;
    if (on === beepOn) return;
    beepOn = on;
    gain.gain.setValueAtTime(on ? 0.8 : 0, audio.currentTime);
    if (on) beeps.push(now);
  }, 1);

  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const draw = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
  let index = 0;
  const capture = (encoder: VideoEncoder, keyFrame: () => boolean) => {
    const now = framesWallNow();
    const white = beepOn;
    draw.fillStyle = white ? "#fff" : "#202020";
    draw.fillRect(0, 0, WIDTH, HEIGHT);
    if (!white) {
      draw.fillStyle = "#606060";
      draw.fillRect((index * 4) % WIDTH, 60, 40, 40);
    }
    const frame = new VideoFrame(canvas, { timestamp: index * 33_333 });
    onFrameCaptured(now, white);
    encoder.encode(frame, { keyFrame: index === 0 || keyFrame() });
    frame.close();
    index += 1;
    return now;
  };
  return {
    track: out.stream.getAudioTracks()[0] as MediaStreamTrack,
    beeps,
    capture,
    stop: () => {
      clearInterval(beepTimer);
      void audio.close().catch(() => {});
    },
  };
}

/** The viewer's probe: beep onsets in the received audio and white frames on screen. */
function startProbe(video: HTMLVideoElement, track: MediaStreamTrack) {
  const audio = new AudioContext();
  void audio.resume().catch(() => {});
  const analyser = audio.createAnalyser();
  analyser.fftSize = 128;
  audio.createMediaStreamSource(new MediaStream([track])).connect(analyser);
  const buffer = new Float32Array(analyser.fftSize);
  const onsets: number[] = [];
  let loudAt = 0;
  const poll = setInterval(() => {
    analyser.getFloatTimeDomainData(buffer);
    let power = 0;
    for (const value of buffer) power += value * value;
    if (Math.sqrt(power / buffer.length) < 0.05) return;
    const now = framesWallNow();
    if (now - loudAt > BEEP_EVERY_MS - 100) onsets.push(now);
    loudAt = now;
  }, 2);

  const flashes: number[] = [];
  const sample = document.createElement("canvas");
  sample.width = 8;
  sample.height = 8;
  const g = sample.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  let white = false;
  let stopped = false;
  const next = () =>
    video.requestVideoFrameCallback((_now, meta) => {
      if (stopped) return;
      g.drawImage(video, 0, 0, 8, 8);
      const [r, gr, b] = g.getImageData(4, 4, 1, 1).data;
      const luma = 0.299 * r! + 0.587 * gr! + 0.114 * b!;
      const isWhite = luma > 128;
      if (isWhite && !white) flashes.push(performance.timeOrigin + meta.expectedDisplayTime);
      white = isWhite;
      next();
    });
  next();
  return {
    onsets,
    flashes,
    stop: () => {
      stopped = true;
      clearInterval(poll);
      void audio.close().catch(() => {});
    },
  };
}

/** The latest value in `sorted` at or before `at`, within `within` ms. */
function before(sorted: readonly number[], at: number, within: number): number | null {
  let found: number | null = null;
  for (const value of sorted) {
    if (value > at) break;
    found = value;
  }
  return found !== null && at - found <= within ? found : null;
}

export async function runLipSync(options: LipSyncRunOptions): Promise<LipSyncRun> {
  const { video } = options;
  const warmupMs = options.warmupMs ?? 4000;
  const senderPc = new RTCPeerConnection();
  const viewerPc = new RTCPeerConnection();
  const send = channels(senderPc);
  const receive = channels(viewerPc);
  const remoteAudio = new Promise<MediaStreamTrack>((resolve) => {
    viewerPc.ontrack = (event) => resolve(event.track);
  });

  // Sender: the first white frame of each beep, on the viewer's clock.
  const whiteCaptures: number[] = [];
  let wasWhite = false;
  const sender = startSender((capture, white) => {
    if (white && !wasWhite) whiteCaptures.push(capture);
    wasWhite = white;
  });
  senderPc.addTrack(sender.track, new MediaStream([sender.track]));
  await connect(senderPc, viewerPc);
  await Promise.all([opened(send.pieces), opened(receive.pieces), opened(send.control)]);
  const audioTrack = await remoteAudio;
  // Chrome feeds a remote track to Web Audio only while a media element plays it too.
  const sink = new Audio();
  sink.muted = true;
  sink.srcObject = new MediaStream([audioTrack]);
  void sink.play().catch(() => {});

  // Sender side of `vctl`: answer pings on the sender's (skewed) clock; take key asks.
  let keyWanted = false;
  send.control.onmessage = (event) => {
    const message = parseFramesControl(event.data);
    if (message?.t === "ping") send.control.send(framesPongText(message.a, framesWallNow() + SKEW));
    if (message?.t === "key") keyWanted = true;
  };

  // Viewer.
  const client = new FramesDecodeClient();
  const path = pickFramesRenderPath(detectFramesRenderEnv(await client.probe()));
  if (!path) throw new Error("no render path");
  const clock = new FramesClock();
  receive.control.onmessage = (event) => {
    const message = parseFramesControl(event.data);
    if (message?.t === "pong") clock.pong(message.a, message.b, framesWallNow());
  };
  const reassembler = new FramesReassembler();
  const videoIn = new FramesVideoIn({
    client,
    path,
    idx: 0,
    now: () => performance.now(),
    sendControl: (text) => receive.control.send(text),
  });
  reassembler.announce(0);
  videoIn.announce({ sender: "speaker", codec: 0, w: WIDTH, h: HEIGHT });
  receive.pieces.binaryType = "arraybuffer";
  let piecesIn = 0;
  receive.pieces.onmessage = (event) => {
    piecesIn += 1;
    const frame = reassembler.push(event.data as ArrayBuffer, performance.now());
    if (frame) videoIn.push(frame);
  };
  video.srcObject = new MediaStream([await videoIn.track]);
  video.play().catch(() => {});

  const audioReceiver = viewerPc.getReceivers().find((entry) => entry.track.kind === "audio");
  if (!audioReceiver) throw new Error("no audio receiver");
  const audioSync = new FramesAudioSync({
    receiver: audioReceiver,
    extraMs: () => framesAudioExtraMs(framesSyncBrowser(navigator.userAgent), 0),
  });
  const probe = startProbe(video, audioTrack);

  // Encoder: capture time on the sender's clock goes in the piece header.
  let seq = 0;
  let lastT0 = -1;
  const captures = new Map<number, number>();
  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      const key = chunk.type === "key";
      const svc = (metadata as { svc?: { temporalLayerId?: number } } | undefined)?.svc;
      const layer = (key ? 0 : (svc?.temporalLayerId ?? 0)) as FramesLayer;
      const capture = captures.get(chunk.timestamp) ?? framesWallNow();
      captures.delete(chunk.timestamp);
      const meta: FramesFrameMeta = {
        key,
        configChange: false,
        layer,
        codec: 0,
        stream: 0,
        rung: 0,
        seq,
        ref: key ? FRAMES_NO_REF : layer === 2 ? seq - 1 : lastT0,
        capture: capture + SKEW,
      };
      if (layer === 0) lastT0 = seq;
      const delay = options.videoDelay?.(seq) ?? 0;
      seq += 1;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const pieces = encodeFramePieces(meta, data);
      const out = () => {
        for (const piece of pieces) if (send.pieces.readyState === "open") send.pieces.send(piece);
      };
      if (delay > 0) setTimeout(out, delay);
      else out();
    },
    error: () => {},
  });
  encoder.configure({
    codec: "vp8",
    width: WIDTH,
    height: HEIGHT,
    bitrate: 300_000,
    framerate: 30,
    latencyMode: "realtime",
    scalabilityMode: "L1T3",
  });
  let frameIndex = 0;
  const captureTimer = setInterval(() => {
    if (encoder.encodeQueueSize > 2) return;
    const at = sender.capture(encoder, () => {
      const wanted = keyWanted;
      keyWanted = false;
      return wanted;
    });
    captures.set(frameIndex * 33_333, at);
    frameIndex += 1;
  }, 33);

  // Viewer timers: the receiver's gap timer, the clock ping, the audio stats.
  const tickTimer = setInterval(() => {
    videoIn.tick();
    const ping = clock.ping(framesWallNow());
    if (ping && receive.control.readyState === "open") receive.control.send(ping);
  }, 20);
  const statsAudio: number[] = [];
  const statsStart = framesWallNow();
  const statsTimer = setInterval(() => {
    void audioSync.poll(clock.rtt).then(() => {
      if (audioSync.delay !== null && framesWallNow() - statsStart >= warmupMs) {
        statsAudio.push(audioSync.delay);
      }
      if (!options.sync) return;
      videoIn.setSync(clock.offset, audioSync.delay);
      audioSync.holdFor(videoIn.syncReport?.video ?? null);
    });
  }, 250);

  const start = framesWallNow();
  await sleep(options.durationMs);

  clearInterval(captureTimer);
  clearInterval(tickTimer);
  clearInterval(statsTimer);
  probe.stop();
  sender.stop();
  encoder.close();

  // One result per beep: its audio onset and its first white frame on screen.
  const lipSync: number[] = [];
  const audioDelay: number[] = [];
  const videoDelay: number[] = [];
  const beeps = sender.beeps.filter((at) => at - start >= warmupMs);
  const heardAudio = beeps.flatMap((beep) => {
    const onset = probe.onsets.find((at) => at >= beep && at - beep < 400);
    return onset === undefined ? [] : [onset - beep];
  });
  for (const beep of beeps) {
    const onset = probe.onsets.find((at) => at >= beep && at - beep < 400);
    const whiteCapture = whiteCaptures.find((at) => at >= beep && at - beep < BEEP_MS);
    if (onset === undefined || whiteCapture === undefined) continue;
    const flash = probe.flashes.find((at) => at >= whiteCapture && at - whiteCapture < 450);
    if (flash === undefined || before(whiteCaptures, flash, 450) !== whiteCapture) continue;
    const audioMs = onset - beep;
    const videoMs = flash - whiteCapture;
    audioDelay.push(audioMs);
    videoDelay.push(videoMs);
    lipSync.push(videoMs - audioMs);
  }
  const report = videoIn.syncReport;
  const run: LipSyncRun = {
    sync: options.sync,
    path,
    beeps: beeps.length,
    lipSync,
    audioDelay,
    videoDelay,
    heardAudio,
    statsAudio,
    median: framesPercentile(lipSync, 0.5),
    p90Abs: framesPercentile(
      lipSync.map((value) => Math.abs(value)),
      0.9,
    ),
    report,
    clockError: clock.offset === null ? null : clock.offset - SKEW,
    jitterBufferTarget: audioSync.heldMs,
    counts: {
      encoded: seq,
      pieces: piecesIn,
      decoded: videoIn.receiver.stats.decoded,
      flashes: probe.flashes.length,
      onsets: probe.onsets.length,
      receiver: { ...videoIn.receiver.stats },
    },
  };
  videoIn.close();
  client.terminate();
  sink.srcObject = null;
  senderPc.close();
  viewerPc.close();
  return run;
}
