import type { FramesCodecSender } from "@/lib/rtc/frames/frames-codec-sender";
import type { FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import type { FramesShareRung } from "@/lib/rtc/frames/frames-share";
import type { FramesCodecTuning } from "@/lib/rtc/frames/frames-tuning";
import type { FramesReceivedFrame, FramesStreamInfo } from "@/lib/rtc/frames/frames-receiver";
import type { MeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import type { MeetLipSyncVideo } from "@/meet-core/src/meet-frames-lip-sync";

/**
 * What the frames carrier (`meet-relay-frames-carrier.ts`) needs from the
 * browser's codecs. The session builds them from the codec workers
 * (`meet-frames-codecs.ts`); tests build them from fakes.
 */

/** One encoded camera stream in the codec worker (`FramesSentStream` fits). */
export type MeetFramesEncodeStream = {
  attach(track: MediaStreamTrack): void;
  requestKey(): void;
  /** Switch codec or size in place; false when the encoder could not. */
  setStep(step: FramesSendStep): Promise<boolean>;
  /** Open or close the small rung (#2638); its frames come to the same `onFrame`. */
  setSmall(on: boolean): void;
  stop(): void;
};

/** The codec choice of this tab's own stream (`FramesCodecSender` fits). */
export type MeetFramesCodecSender = Pick<
  FramesCodecSender,
  "current" | "startStep" | "close" | "setReceivers" | "onFrame" | "setSmall" | "tick"
> &
  Partial<Pick<FramesCodecSender, "costP90Ms">>;

/** One incoming stream from frame to track (`FramesVideoIn` fits). */
export type MeetFramesVideoIn = {
  readonly track: Promise<MediaStreamTrack>;
  readonly progress: number;
  setSync: MeetLipSyncVideo["setSync"];
  readonly syncReport: MeetLipSyncVideo["syncReport"];
  announce(info: FramesStreamInfo): void;
  push(frame: FramesReceivedFrame): void;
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
        step: FramesSendStep,
        handlers: {
          onFrame: (frame: FramesEncodedFrame) => void;
          onStop: (reason: "stopped" | "ended" | "error") => void;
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
        sendControl: (text: string) => void;
        onFailed: () => void;
      }) => MeetFramesVideoIn)
    | null;
  close(): void;
};
