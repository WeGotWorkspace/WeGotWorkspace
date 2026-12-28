import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { watchMeetFramesFlowing } from "@/meet-core/src/meet-frames-flowing";
import { watchMeetFramesStall } from "@/meet-core/src/meet-frames-stall";

/** While frames look right, the blank-frame watch looks this often instead of every frame. */
const GOOD_FRAME_RECHECK_MS = 300;

type MeetStreamVideoProps = {
  stream: MediaStream | null;
  className?: string;
  mirrored?: boolean;
  /**
   * Mute speaker playback. Required for local camera/mic/screen preview — the
   * capture track must never loop through speakers. Remote tiles stay unmuted.
   */
  muted?: boolean;
  /** When set, detect blank/zero-size frames (remote camera off while track stays "live") and notify. */
  onPresentationViable?: (viable: boolean) => void;
  /**
   * Called once per stream when a frame is actually presented. Knowing the
   * size is not enough: a resumed link keeps its size while no new frame has
   * arrived yet, and the element then paints black.
   */
  onFirstFrame?: () => void;
  /**
   * Told `true` when frames arrive at a camera's pace and `false` when they
   * stop again (#2801): a tile whose camera is announced off shows the picture
   * without waiting for the announcement that it is on again.
   */
  onFramesFlowing?: (flowing: boolean) => void;
  /**
   * Told `true` when no new frame came for a few seconds while the track stays
   * live (#3027: a locked phone), and `false` when frames come again. Told
   * `false` when the watch stops, so a tile never keeps a stale stall.
   */
  onFramesStalled?: (stalled: boolean) => void;
};

export function MeetStreamVideo({
  stream,
  className,
  mirrored = false,
  muted = false,
  onPresentationViable,
  onFirstFrame,
  onFramesFlowing,
  onFramesStalled,
}: MeetStreamVideoProps) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const onPresentationViableRef = useRef(onPresentationViable);
  onPresentationViableRef.current = onPresentationViable;
  // A callback appearing later (tile turns its remote video on) must start the watcher.
  const watching = onPresentationViable != null;
  const onFirstFrameRef = useRef(onFirstFrame);
  onFirstFrameRef.current = onFirstFrame;
  const wantsFirstFrame = Boolean(onFirstFrame);
  const onFramesFlowingRef = useRef(onFramesFlowing);
  onFramesFlowingRef.current = onFramesFlowing;
  const wantsFlow = Boolean(onFramesFlowing);
  const onFramesStalledRef = useRef(onFramesStalled);
  onFramesStalledRef.current = onFramesStalled;
  const wantsStall = Boolean(onFramesStalled);

  useEffect(() => {
    const node = ref.current;
    if (!node || !stream) return;

    const play = () => {
      void node.play().catch(() => {
        // Autoplay may resume once the user has joined the call.
      });
    };

    node.muted = muted;
    node.defaultMuted = muted;
    node.volume = muted ? 0 : 1;
    node.srcObject = stream;
    play();

    const onAddTrack = () => play();
    stream.addEventListener("addtrack", onAddTrack);

    return () => {
      stream.removeEventListener("addtrack", onAddTrack);
      node.srcObject = null;
    };
  }, [muted, stream]);

  useEffect(() => {
    const el = ref.current;
    const notify = onPresentationViableRef.current;
    if (!el || !stream || !notify) return;

    let badFrames = 0;
    let rafId = 0;
    let intervalId = 0;
    let timeoutId = 0;
    // A good frame tells the tile only after a bad spell: a state set per
    // frame per tile is work the main thread does 30 times a second for
    // every video. A bad spell is told every time, since the tile can reset
    // itself to viable on its own (new stream, camera back).
    let viable: boolean | null = null;
    const report = (next: boolean) => {
      if (next && viable === true) return;
      viable = next;
      notify(next);
    };

    const applyMetrics = (): boolean => {
      const w = el.videoWidth;
      const h = el.videoHeight;
      if (w > 2 && h > 2) {
        badFrames = 0;
        report(true);
        return true;
      }
      if (el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        badFrames += 1;
        if (badFrames >= 12) report(false);
      }
      return false;
    };

    const onLoaded = () => {
      badFrames = 0;
      report(true);
    };

    el.addEventListener("loadeddata", onLoaded);

    if (typeof el.requestVideoFrameCallback === "function") {
      // A good frame: look again in a while. A bad one: look at the next
      // frame, so 12 bad frames in a row still turn the tile to the avatar.
      const tick: VideoFrameRequestCallback = () => {
        rafId = 0;
        if (applyMetrics()) {
          timeoutId = window.setTimeout(() => {
            timeoutId = 0;
            rafId = el.requestVideoFrameCallback(tick);
          }, GOOD_FRAME_RECHECK_MS);
        } else {
          rafId = el.requestVideoFrameCallback(tick);
        }
      };
      rafId = el.requestVideoFrameCallback(tick);
    } else {
      intervalId = window.setInterval(applyMetrics, 350);
    }

    return () => {
      el.removeEventListener("loadeddata", onLoaded);
      if (typeof el.cancelVideoFrameCallback === "function" && rafId) {
        el.cancelVideoFrameCallback(rafId);
      }
      if (intervalId) window.clearInterval(intervalId);
      if (timeoutId) window.clearTimeout(timeoutId);
      notify(true);
    };
  }, [stream, watching]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !stream || !wantsFirstFrame) return;
    let done = false;
    let intervalId = 0;
    const presented = () => {
      if (done) return;
      done = true;
      window.clearInterval(intervalId);
      onFirstFrameRef.current?.();
    };
    if (typeof el.requestVideoFrameCallback === "function") {
      const id = el.requestVideoFrameCallback(presented);
      return () => {
        done = true;
        el.cancelVideoFrameCallback?.(id);
      };
    }
    // Without frame callbacks: the first time the element has a size and data.
    const check = () => {
      if (el.videoWidth > 2 && el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) presented();
    };
    intervalId = window.setInterval(check, 200);
    return () => {
      done = true;
      window.clearInterval(intervalId);
    };
  }, [stream, wantsFirstFrame]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !stream || !wantsFlow) return;
    return watchMeetFramesFlowing(el, (flowing) => onFramesFlowingRef.current?.(flowing));
  }, [stream, wantsFlow]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !stream || !wantsStall) return;
    // Kept from here: by cleanup the ref already holds the next render's
    // callback, which is undefined when the tile stopped watching.
    const notify = onFramesStalledRef.current;
    let stalled = false;
    const stop = watchMeetFramesStall(el, (next) => {
      stalled = next;
      onFramesStalledRef.current?.(next);
    });
    return () => {
      stop();
      if (stalled) notify?.(false);
    };
  }, [stream, wantsStall]);

  if (!stream) return null;

  return (
    <video
      ref={ref}
      autoPlay
      muted={muted}
      playsInline
      className={cn("meet-stream-video", className)}
      style={{
        transform: mirrored ? "scaleX(-1)" : "scaleX(1)",
      }}
    />
  );
}
