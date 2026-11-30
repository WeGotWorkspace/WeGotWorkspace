import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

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
};

export function MeetStreamVideo({
  stream,
  className,
  mirrored = false,
  muted = false,
  onPresentationViable,
  onFirstFrame,
}: MeetStreamVideoProps) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const onPresentationViableRef = useRef(onPresentationViable);
  onPresentationViableRef.current = onPresentationViable;
  // A callback appearing later (tile turns its remote video on) must start the watcher.
  const watching = onPresentationViable != null;
  const onFirstFrameRef = useRef(onFirstFrame);
  onFirstFrameRef.current = onFirstFrame;
  const wantsFirstFrame = Boolean(onFirstFrame);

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

    const applyMetrics = () => {
      const w = el.videoWidth;
      const h = el.videoHeight;
      if (w > 2 && h > 2) {
        badFrames = 0;
        notify(true);
      } else if (el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        badFrames += 1;
        if (badFrames >= 12) notify(false);
      }
    };

    const onLoaded = () => {
      badFrames = 0;
      notify(true);
    };

    el.addEventListener("loadeddata", onLoaded);

    if (typeof el.requestVideoFrameCallback === "function") {
      const tick: VideoFrameRequestCallback = () => {
        applyMetrics();
        rafId = el.requestVideoFrameCallback(tick);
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
