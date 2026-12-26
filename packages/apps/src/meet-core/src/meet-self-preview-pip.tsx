import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Mic, MicOff, PictureInPicture2 } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { cn } from "@/lib/utils";

type MeetSelfPreviewPiPProps = {
  name: string;
  videoOn: boolean;
  micOn: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onInfo: (message: string) => void;
  onError: (message: string) => void;
  /**
   * The browser's own picture-in-picture: a button, plus a mirrored copy of the
   * camera drawn every frame for it. Off where it is not offered (the phone call
   * grid), so that copy costs nothing.
   */
  systemPip?: boolean;
  /** The name tag; defaults to "<name> (you)". */
  label?: string;
  /** On release, move to the nearest corner instead of staying where dropped. */
  snapToCorner?: boolean;
  /** Where it first appears: top right (default) or bottom right. */
  initialCorner?: "top-right" | "bottom-right";
};

/** Distance from the edges, at rest and after a snap. */
const PIP_MARGIN = 12;

function canRequestBrowserPiP(video: HTMLVideoElement | null) {
  if (!video) return false;
  return (
    "pictureInPictureEnabled" in document &&
    (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled &&
    typeof (video as HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> })
      .requestPictureInPicture === "function"
  );
}

export function MeetSelfPreviewPiP({
  name,
  videoOn,
  micOn,
  videoRef,
  onInfo,
  onError,
  systemPip = true,
  label,
  snapToCorner = false,
  initialCorner = "top-right",
}: MeetSelfPreviewPiPProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const mirrorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mirrorRafRef = useRef<number | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [isBrowserPiP, setIsBrowserPiP] = useState(false);
  const [pipAspectRatio, setPipAspectRatio] = useState<number | null>(null);

  const clampPosition = (x: number, y: number) => {
    const root = rootRef.current;
    const parent = root?.parentElement;
    if (!root || !parent) return { x, y };
    const maxX = Math.max(0, parent.clientWidth - root.offsetWidth);
    const maxY = Math.max(0, parent.clientHeight - root.offsetHeight);
    return {
      x: Math.max(0, Math.min(x, maxX)),
      y: Math.max(0, Math.min(y, maxY)),
    };
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoOn) {
      setPipAspectRatio(null);
      return;
    }
    const update = () => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      setPipAspectRatio(w > 0 && h > 0 ? w / h : null);
    };
    update();
    video.addEventListener("loadedmetadata", update);
    video.addEventListener("resize", update);
    return () => {
      video.removeEventListener("loadedmetadata", update);
      video.removeEventListener("resize", update);
    };
  }, [videoOn, videoRef]);

  // The size changed (camera shape, system picture-in-picture): stay inside,
  // and in a corner when it snaps.
  useEffect(() => {
    setPosition((prev) =>
      prev ? (settleRef.current?.(prev) ?? clampPosition(prev.x, prev.y)) : prev,
    );
  }, [pipAspectRatio, isBrowserPiP]);

  useEffect(() => {
    const root = rootRef.current;
    const parent = root?.parentElement;
    if (!root || !parent || position) return;
    const defaultX = Math.max(0, parent.clientWidth - root.offsetWidth - PIP_MARGIN);
    const defaultY =
      initialCorner === "bottom-right"
        ? Math.max(0, parent.clientHeight - root.offsetHeight - PIP_MARGIN)
        : PIP_MARGIN;
    setPosition({ x: defaultX, y: defaultY });
  }, [position, initialCorner]);

  useEffect(() => {
    const handleResize = () => {
      if (!position) return;
      setPosition((prev) => {
        if (!prev) return prev;
        return settleRef.current?.(prev) ?? clampPosition(prev.x, prev.y);
      });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [position]);

  const toggleBrowserPiP = async () => {
    const video = pipVideoRef.current;
    if (!video) {
      onInfo(meetLabels.pipNotReady);
      return;
    }
    if (!video.srcObject) {
      onInfo(meetLabels.pipNotReady);
      return;
    }
    const doc = document as Document & {
      pictureInPictureElement?: Element | null;
      exitPictureInPicture?: () => Promise<void>;
    };
    if (!canRequestBrowserPiP(video)) {
      onInfo(meetLabels.pipUnsupported);
      return;
    }
    try {
      if (doc.pictureInPictureElement && doc.exitPictureInPicture) {
        await doc.exitPictureInPicture();
      } else {
        await video.play().catch(() => {
          // Autoplay may already be active on the visible preview.
        });
        await video.requestPictureInPicture();
      }
    } catch {
      onError(meetLabels.pipError);
    }
  };

  useEffect(() => {
    const video = pipVideoRef.current;
    if (!video) return;
    const onEnter = () => setIsBrowserPiP(true);
    const onLeave = () => setIsBrowserPiP(false);
    video.addEventListener("enterpictureinpicture", onEnter);
    video.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      video.removeEventListener("enterpictureinpicture", onEnter);
      video.removeEventListener("leavepictureinpicture", onLeave);
      setIsBrowserPiP(false);
    };
  }, [videoOn]);

  /**
   * Browser Picture-in-Picture uses raw decoded frames; CSS `scaleX(-1)` on the page video does
   * not flip system PiP. Mirror by drawing the visible preview into a canvas stream for PiP only.
   */
  useLayoutEffect(() => {
    const stopMirrorLoop = () => {
      if (mirrorRafRef.current != null) {
        cancelAnimationFrame(mirrorRafRef.current);
        mirrorRafRef.current = null;
      }
      const pip = pipVideoRef.current;
      if (pip) pip.srcObject = null;
    };

    if (!videoOn || !systemPip) {
      stopMirrorLoop();
      return;
    }

    const display = videoRef.current;
    const pip = pipVideoRef.current;
    const canvas = mirrorCanvasRef.current;
    if (!display || !pip || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      stopMirrorLoop();
      return;
    }

    const stream = canvas.captureStream(30);
    pip.srcObject = stream;
    void pip.play().catch(() => {
      // Autoplay may already be active once frames reach the canvas stream.
    });

    const tick = () => {
      mirrorRafRef.current = requestAnimationFrame(tick);
      const w = display.videoWidth;
      const h = display.videoHeight;
      if (!w || !h) return;

      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(display, 0, 0, w, h);
      ctx.restore();
    };

    mirrorRafRef.current = requestAnimationFrame(tick);

    return () => {
      stopMirrorLoop();
    };
  }, [videoOn, videoRef, systemPip]);

  useEffect(() => {
    const video = pipVideoRef.current;
    if (!systemPip || !video || !videoOn || !canRequestBrowserPiP(video)) return;

    const doc = document as Document & {
      pictureInPictureElement?: Element | null;
      exitPictureInPicture?: () => Promise<void>;
    };

    const onVisibilityChange = () => {
      const currentVideo = pipVideoRef.current;
      if (!currentVideo?.srcObject) return;
      const isHidden = document.visibilityState === "hidden";
      if (isHidden) {
        if (doc.pictureInPictureElement) return;
        void currentVideo
          .play()
          .catch(() => {
            // Autoplay may already be active on the visible preview.
          })
          .then(() => currentVideo.requestPictureInPicture())
          .catch(() => {
            // Browsers can block PiP auto-entry without recent user interaction.
          });
        return;
      }
      if (doc.pictureInPictureElement === currentVideo && doc.exitPictureInPicture) {
        void doc.exitPictureInPicture().catch(() => {
          // Ignore close failures; user might have already dismissed PiP.
        });
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [videoOn, systemPip]);

  /** The nearest corner, PIP_MARGIN in from the edges. */
  const snapPosition = (at: { x: number; y: number }) => {
    const root = rootRef.current;
    const parent = root?.parentElement;
    if (!root || !parent) return at;
    const right = parent.clientWidth - root.offsetWidth - PIP_MARGIN;
    const bottom = parent.clientHeight - root.offsetHeight - PIP_MARGIN;
    return clampPosition(
      at.x + root.offsetWidth / 2 < parent.clientWidth / 2 ? PIP_MARGIN : right,
      at.y + root.offsetHeight / 2 < parent.clientHeight / 2 ? PIP_MARGIN : bottom,
    );
  };

  // Read by the resize effects: the latest snap, or none.
  const settleRef = useRef<((at: { x: number; y: number }) => { x: number; y: number }) | null>(
    null,
  );
  settleRef.current = snapToCorner ? snapPosition : null;

  const handlePointerDown = (event: {
    target: EventTarget | null;
    clientX: number;
    clientY: number;
  }) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const root = rootRef.current;
    if (!root) return;
    const start = position ?? { x: PIP_MARGIN, y: PIP_MARGIN };
    const startX = event.clientX;
    const startY = event.clientY;
    setDragging(true);
    const onMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      setPosition(clampPosition(start.x + deltaX, start.y + deltaY));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragging(false);
      if (snapToCorner) setPosition((prev) => (prev ? snapPosition(prev) : prev));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const x = position?.x ?? PIP_MARGIN;
  const y = position?.y ?? PIP_MARGIN;

  return (
    <div
      ref={rootRef}
      onPointerDown={handlePointerDown}
      className={cn(
        "meet-pip z-20",
        isBrowserPiP ? "meet-pip--sm" : "meet-pip--md",
        dragging && "meet-pip--dragging",
      )}
      data-shape={
        pipAspectRatio == null ? undefined : pipAspectRatio < 1 ? "portrait" : "landscape"
      }
      style={{
        transform: `translate(${x}px, ${y}px)`,
        ...(pipAspectRatio != null ? { aspectRatio: pipAspectRatio } : {}),
      }}
    >
      {videoOn ? (
        <>
          <div className="meet-pip__video-wrap">
            <video ref={videoRef} autoPlay muted playsInline className="meet-pip__video" />
          </div>
          {systemPip ? (
            <>
              <canvas ref={mirrorCanvasRef} className="meet-pip__mirror-canvas" aria-hidden />
              <video
                ref={pipVideoRef}
                autoPlay
                muted
                playsInline
                className="meet-pip__pip-source"
                aria-hidden
              />
            </>
          ) : null}
        </>
      ) : (
        <div className="flex h-full items-center justify-center">
          <UserAvatar displayName={name} compact size="lg" />
        </div>
      )}
      <div className="meet-pip__label">
        {micOn ? <Mic className="size-3" /> : <MicOff className="size-3 text-red-400" />}
        <span className="max-w-24 truncate">{label ?? meetLabels.selfPreview(name)}</span>
      </div>
      {systemPip ? (
        <IconButton
          onClick={() => void toggleBrowserPiP()}
          icon={<PictureInPicture2 />}
          label={meetLabels.openSystemPip}
          size="md"
          variant="outline"
          className="meet-pip__pip-button"
        />
      ) : null}
    </div>
  );
}
