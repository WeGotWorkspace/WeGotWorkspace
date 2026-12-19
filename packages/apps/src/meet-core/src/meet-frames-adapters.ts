import type { FramesRungWant } from "@/lib/rtc/frames/frames-control";
import type { FramesAudioReceiver } from "@/lib/rtc/frames/frames-audio-sync";
import type { FramesCodecSender } from "@/lib/rtc/frames/frames-codec-sender";
import type { FramesGateState, FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import type { FramesFan } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesFaultHooks } from "@/lib/rtc/frames/frames-faults";
import type { FramesShareRung } from "@/lib/rtc/frames/frames-share";
import type { FramesWorkerLinksClient } from "@/lib/rtc/frames/frames-worker-links-client";
import type { FramesCodecTuning } from "@/lib/rtc/frames/frames-tuning";
import type {
  FramesReceivedFrame,
  FramesReceiverStats,
  FramesStreamInfo,
} from "@/lib/rtc/frames/frames-receiver";
import type { FramesCodecId, FramesRung } from "@/lib/rtc/frames/frames-wire";
import type { MeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import type { MeetLipSyncReport, MeetLipSyncVideo } from "@/meet-core/src/meet-frames-lip-sync";
import type {
  MeetFramesKind,
  MeetFramesShareSource,
  MeetFramesStall,
} from "@/meet-core/src/meet-frames-own-sender";

/**
 * What the frames carrier (`meet-relay-frames-carrier.ts`) needs from the
 * browser's codecs. The session builds them from the codec workers
 * (`meet-frames-codecs.ts`); tests build them from fakes.
 */

/** A codec choice's step, with the relay rung's bitrate when the tree priced one (#2936). */
export type MeetFramesEncodeStep = FramesSendStep & { bitrate?: number };

/** One encoded camera stream in the codec worker (`FramesSentStream` fits). */
export type MeetFramesEncodeStream = {
  attach(track: MediaStreamTrack): void;
  /** A keyframe of the main rung (0, default) or the small rung (1). */
  requestKey(rung?: FramesRung): void;
  /** Switch codec, size or bitrate (a relay rung, #2936) in place; false when the encoder could not. */
  setStep(step: MeetFramesEncodeStep): Promise<boolean>;
  /** Open or close the small rung (#2638); its frames come to the same `onFrame`. */
  setSmall(on: boolean): void;
  /**
   * Camera frames that reached the encoder so far, and how many it dropped
   * (#2959): the camera watchdog tells a stalled encoder from a stalled
   * camera. Null once the stream stopped; absent where the encoder cannot tell.
   */
  input?(): Promise<{ framesIn: number; dropped: number } | null>;
  stop(): void;
};

/** The codec choice of this tab's own stream (`FramesCodecSender` fits). */
export type MeetFramesCodecSender = Pick<
  FramesCodecSender,
  "current" | "startStep" | "close" | "setReceivers" | "onFrame" | "setSmall" | "tick"
> &
  Partial<Pick<FramesCodecSender, "costP90Ms" | "gate" | "setScaled" | "setSourceFrameRate">>;

/**
 * One sender's camera from frames to track (`FramesVideoIn` fits): one
 * stream per rung (#2638), one decoder and one track for the tile.
 */
export type MeetFramesVideoIn = {
  readonly track: Promise<MediaStreamTrack>;
  readonly progress: number;
  /** The sender's frames the handed ones stand for, from their seq steps (#2727). */
  readonly sent: number;
  /** Each rung's receiver counters, for the debug stats (#2761). */
  readonly rungStats?: Record<string, FramesReceiverStats>;
  setSync: MeetLipSyncVideo["setSync"];
  readonly syncReport: MeetLipSyncVideo["syncReport"];
  /** A stream of `rung` announced at `idx`; without `idx`, a re-announce of a known rung. */
  announce(info: FramesStreamInfo, rung?: FramesRung, idx?: number): void;
  push(frame: FramesReceivedFrame, rung?: FramesRung): void;
  /** The rung the tile should show; the shown one stays until the wanted one decodes. */
  want(rung: FramesRung): void;
  readonly shownRung: FramesRung | null;
  idxOf(rung: FramesRung): number | null;
  rungs(): FramesRung[];
  dropRung(rung: FramesRung): void;
  tick(): void;
  close(): void;
};

/** What this browser can do with frames; the session builds it from probes, tests from fakes. */
export type MeetFramesCodecs = {
  /** The `frames-cap` this tab announces on every link. */
  cap: MeetFramesCap;
  /** Open the camera encoder on a step, or null where this browser cannot send frames. */
  openEncoder:
    | ((
        step: MeetFramesEncodeStep,
        handlers: {
          onFrame: (frame: FramesEncodedFrame) => void;
          onStop: (reason: "stopped" | "ended" | "error", message?: string) => void;
          onSmallStop: () => void;
        },
        /** A share's own rung, size, frame rate, bitrate and hint (#2639); the camera's when absent. */
        share?: FramesShareRung,
      ) => MeetFramesEncodeStream)
    | null;
  /** The codec choice for this tab's stream; the carrier makes one per call. */
  openSender: (
    hooks: {
      switchTo: (step: FramesSendStep) => Promise<boolean>;
      reopen: (step: FramesSendStep | null) => void;
    },
    /** A share's sizes and frame rate (#2639); the camera's when absent. */
    tuning?: FramesCodecTuning,
  ) => MeetFramesCodecSender;
  /** A decoder and renderer for one stream, or null where this browser cannot show frames. */
  openVideoIn:
    | ((options: {
        idx: number;
        rung: FramesRung;
        sendControl: (text: string) => void;
        onFailed: () => void;
        /** The codec worker holds the link's `vkey` and `vdelta` as this link (#2807). */
        workerLink?: number;
      }) => MeetFramesVideoIn)
    | null;
  /**
   * The codec worker can hold the frame channels of this call (#2807): the
   * carrier hands every link's `vkey` and `vdelta` there. Absent or null:
   * the page reads them.
   */
  links?: FramesWorkerLinksClient | null;
  close(): void;
};

/** What the frames carrier needs from the call (`MeetRtcSession` builds it). */
export type MeetFramesHost = {
  now: () => number;
  myId: () => string | null;
  pc: (remoteId: string) => RTCPeerConnection | null;
  /** A text frame on the `meet` channel to one remote. */
  sendMeet: (remoteId: string, text: string) => void;
  /** The camera track the encoder reads, or null while there is none. */
  camera: () => MediaStreamTrack | null;
  /** The live share, which the encoder reads instead of the camera (#2639); null while none. */
  share?: () => MeetFramesShareSource | null;
  /** Child role: the relay `sender` named for this tab, or null. */
  trustedRelay: (sender: string) => string | null;
  /** Frame channels of a link opened or closed: the sender plans again. */
  linksChanged: () => void;
  /** The camera stalled while sending frames (#2959): open it again. */
  cameraStalled?: (track: MediaStreamTrack) => void;
  /** Lip sync: the sender's audio receiver on the direct connection. */
  audioReceiver?: (sender: string) => FramesAudioReceiver | null;
  /** Lip sync: audio delay the stats leave out, ms. */
  audioExtraMs?: () => number;
  /** The wall clock capture times are on; `framesWallNow` by default. */
  wallNow?: () => number;
  /** Fault hooks for the recovery e2e; the development build's own by default. */
  faults?: FramesFaultHooks | null;
  /** Low-data mode: every sender on the small rung (#2638). */
  lowData?: () => boolean;
};

/** The carrier's sender role, for the e2e and tests. */
export type MeetFramesSending = {
  kind: MeetFramesKind;
  /** The cost gate's last p90 encode time per frame, ms (debug stats, e2e). */
  encodeP90Ms: number | null;
  targets: string[];
  encoding: boolean;
  links: string[];
  choice: ReturnType<MeetFramesCodecSender["current"]> | null;
  /** The cost gate's floor and remembered cost per step (debug stats). */
  gate: FramesGateState | null;
  /** `frames-cap.dec` of each receiver the codec choice hears. */
  receivers: Record<string, readonly FramesCodecId[] | null>;
  keyAsks: FramesFan["upstreamStats"];
  /** The rungs each target gets (#2638). */
  rungs: Record<string, FramesRung[]>;
  /** The small rung is wanted: the camera's encoder runs it. */
  small: boolean;
  /** Kinds that left frames for this call after an encoder error. */
  failed: MeetFramesKind[];
  /** The last time an encoder stopped: why, and the error message (debug stats). */
  lastStop: { kind: MeetFramesKind; reason: string; message: string | null; at: number } | null;
  /** What the camera watchdog last found, and what it did (#2959). */
  stall: MeetFramesStall | null;
};

/** What the carrier decodes from one sender, for the e2e and the debug stats. */
export type MeetFramesReceiving = {
  relay: string;
  shown: number;
  /** The sender's frames the shown ones stand for, from their seq steps (#2727). */
  sent: number;
  /** Each rung's receiver counters (#2761). */
  rx?: Record<string, FramesReceiverStats>;
  codec: number | null;
  lip: MeetLipSyncReport | null;
  /** The rung this tab asks for, and the rung the tile shows (#2638). */
  want: FramesRungWant;
  rung: FramesRung | null;
};
