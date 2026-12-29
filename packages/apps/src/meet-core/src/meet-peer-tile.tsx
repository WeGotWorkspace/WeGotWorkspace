import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff, Pin } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { useAppToast } from "@/hooks/use-app-toast";
import { UserAvatar, avatarColorForUserId } from "@/user-avatar/src/user-avatar";
import { shouldMirrorMeetStream } from "@/meet-core/src/meet-stream-mirror";
import { MeetStreamVideo } from "@/meet-core/src/meet-stream-video";
import { Tag } from "@/tag/src/tag";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { usePeerStreamPresence } from "@/meet-core/src/use-peer-stream-presence";
import { useMeetViewReport, type MeetViewState } from "@/meet-core/src/use-meet-view-report";
import { useMeetTileFit } from "@/meet-core/src/meet-tile-fit";
import { cn } from "@/lib/utils";

type MeetPeerTileProps = {
  name: string;
  stream: MediaStream | null;
  compact?: boolean;
  spotlight?: boolean;
  speaking?: boolean;
  caption?: string;
  userId?: string;
  /** The local participant's own tile. Only this tile's camera is drawn mirrored. */
  self?: boolean;
  /** Inbound RTP heuristics; null = omit override. */
  remoteMedia?: { camera: boolean; mic: boolean } | null;
  /** Peer's announced mic/camera (control chat); when set, overrides track/stats for UI. */
  disclosedMedia?: {
    camera: boolean;
    mic: boolean;
    screen?: boolean;
    /** The share is paused while the sharer's page is in the background (#2938). */
    screenPaused?: boolean;
  } | null;
  /** Self tile: mirrors dock mic. When set with onToggleMic, mute toggles local mic. */
  micOn?: boolean;
  onToggleMic?: () => void;
  /**
   * Mute `<video>` playback. Defaults on for the self tile so local mic never
   * loops through speakers. Remote tiles stay unmuted (they carry remote audio).
   */
  muted?: boolean;
  /**
   * Host/moderator: set this remote peer muted (`true`) or unmuted (`false`).
   * Omitted for guests and self.
   */
  onMuteParticipant?: (muted: boolean) => void;
  /**
   * Local pin. When omitted, the tile keeps its own state for Storybook.
   * A live call passes `pinned` from the parent, which is what makes pin exclusive.
   */
  pinned?: boolean;
  onTogglePin?: (pinned: boolean) => void;
  /**
   * Low-data receive cap. The stream stays mounted so audio continues; the
   * picture is replaced by the avatar.
   */
  hideVideo?: boolean;
  /**
   * Skip the media element. A pinned peer's filmstrip copy still reads
   * `stream` for the mic indicator; the featured tile owns playback.
   */
  omitPlayback?: boolean;
  /**
   * The remote peer this tile shows. While the tile plays that peer's stream
   * it tells them its size, so they send video that fits (#2463). Absent on
   * the self tile and on a stage that is parked.
   */
  remoteId?: string;
  /** The featured (large) tile of a pinned peer: that sender may send it sharper (#2464). */
  featured?: boolean;
};

export function MeetPeerTile({
  name,
  stream,
  compact,
  spotlight,
  speaking,
  caption,
  userId,
  self = false,
  remoteMedia,
  disclosedMedia,
  micOn,
  onToggleMic,
  onMuteParticipant,
  pinned: pinnedProp,
  onTogglePin,
  muted,
  hideVideo = false,
  omitPlayback = false,
  remoteId,
  featured = false,
}: MeetPeerTileProps) {
  const toast = useAppToast();
  const [uncontrolledPinned, setUncontrolledPinned] = useState(false);
  const pinned = pinnedProp ?? uncontrolledPinned;
  const { cameraRendering, micLive } = usePeerStreamPresence(stream);
  const [remoteVideoOk, setRemoteVideoOk] = useState(true);
  // A remote tile shows the avatar until its first frame arrives (#2465): a
  // new speaker's link resumes from paused, and a black box reads as broken.
  const [framed, setFramed] = useState(false);
  // Scrolled out of the grid's view (#2815): its sender pauses video, so the
  // tile shows the avatar, and on the way back until a new frame comes:
  // never the last frame, frozen.
  const [away, setAway] = useState(false);
  const onViewState = useCallback((state: MeetViewState) => setAway(state === "hidden"), []);

  const onPresentationViable = useCallback((viable: boolean) => {
    setRemoteVideoOk(viable);
  }, []);
  const onFirstFrame = useCallback(() => setFramed(true), []);
  // Camera announced off, but frames arrive at a camera's pace again (#2801):
  // the camera is back. The announcement comes over the server seconds later;
  // show the picture now, and hide it again if the frames stop first.
  const [cameraBack, setCameraBack] = useState(false);
  // Video on, but no new frame for a few seconds (#3027): a locked phone or an
  // app in the background keeps its track live and sends nothing, so the tile
  // shows the camera-off avatar instead of the last frame, frozen.
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    setRemoteVideoOk(true);
  }, [cameraRendering, disclosedMedia?.camera, stream]);

  const statsAllowCamera = remoteMedia?.camera !== false;
  const statsAllowMic = remoteMedia?.mic !== false;
  const cameraFromTracks = cameraRendering && statsAllowCamera;
  const micFromTracks = micLive && statsAllowMic;

  // A screen share replaces the peer's video track — render it even when the
  // camera toggle is announced as off.
  const cameraAnnouncedOff =
    !!disclosedMedia && !disclosedMedia.camera && !disclosedMedia.screen && !hideVideo;
  const showRemoteVideo =
    !hideVideo &&
    !omitPlayback &&
    !!(
      stream &&
      (disclosedMedia
        ? disclosedMedia.camera || disclosedMedia.screen || cameraBack
        : cameraFromTracks)
    );
  const isSelfMute = typeof onToggleMic === "function";
  const micLiveUi = isSelfMute
    ? Boolean(micOn)
    : disclosedMedia
      ? disclosedMedia.mic
      : micFromTracks;
  const playbackStream = stream && stream.getTracks().length > 0 ? stream : null;
  useEffect(() => {
    setCameraBack(false);
  }, [disclosedMedia?.camera, playbackStream, away, hideVideo]);
  useEffect(() => {
    setFramed(false);
  }, [playbackStream, showRemoteVideo, away]);
  const awaitingFirstFrame = !self && showRemoteVideo && !framed;
  // Watched only once a frame came, and never on a screen share: a still
  // slide sends no new frames and is not frozen. A tile scrolled away shows the
  // avatar already and its sender pauses on purpose.
  const watchesStall = !self && showRemoteVideo && framed && !away && !disclosedMedia?.screen;
  const frozen = watchesStall && stalled;
  // The sharer's page is in the background (#2938): the share stops or crawls
  // at 1 fps, so the tile says why instead of holding the last frame.
  const sharePaused = !self && !!disclosedMedia?.screen && !!disclosedMedia.screenPaused;
  const showAvatarFill =
    !showRemoteVideo || !remoteVideoOk || awaitingFirstFrame || frozen || sharePaused;
  const mirrored = shouldMirrorMeetStream(stream, { local: self, screen: disclosedMedia?.screen });
  // A layout fact, not a media fact: report the tile while it mounts playback,
  // whether or not frames arrive, so a paused link can always resume. A
  // low-data avatar tile reports nothing, so its sender sends audio only.
  const tileRef = useRef<HTMLDivElement | null>(null);
  const reportsView = !self && playbackStream !== null && !omitPlayback && !hideVideo;
  const fit = useMeetTileFit(tileRef, { screen: Boolean(disclosedMedia?.screen), featured });
  useMeetViewReport(reportsView ? (remoteId ?? null) : null, tileRef, {
    featured,
    contain: fit === "contain",
    onState: onViewState,
  });
  const playbackMuted = muted ?? isSelfMute;
  const canForceMute = !isSelfMute && typeof onMuteParticipant === "function";
  const canToggleMute = isSelfMute || canForceMute;
  const muteLabel = micLiveUi ? meetLabels.mutePeer(name) : meetLabels.unmutePeer(name);
  const onMuteClick = () => {
    if (isSelfMute) {
      onToggleMic();
      toast.show(micLiveUi ? meetLabels.microphoneMuted : meetLabels.microphoneUnmuted, {
        severity: "info",
      });
      return;
    }
    onMuteParticipant?.(micLiveUi);
  };
  const onPinClick = () => {
    const next = !pinned;
    if (pinnedProp === undefined) setUncontrolledPinned(next);
    onTogglePin?.(next);
  };
  const avatar = (
    <UserAvatar
      displayName={name}
      compact
      size="xl"
      color={userId ? avatarColorForUserId(userId) : undefined}
    />
  );
  const identity = caption ? (
    <div className="meet-peer-tile__identity">
      <p className="meet-peer-tile__caption">{caption}</p>
    </div>
  ) : null;

  return (
    <div
      ref={tileRef}
      className={cn(
        "meet-peer-tile",
        compact && "meet-peer-tile--compact",
        spotlight && "meet-peer-tile--spotlight",
      )}
      // The stage flips `data-speaking` in the DOM on speech changes (#2640);
      // the ring and the tag follow it in CSS.
      data-speech-id={userId}
      // The view registry's DOM check finds the tile by its remote (#2815).
      data-meet-view={reportsView && remoteId ? remoteId : undefined}
      data-fit={fit}
      data-speaking={speaking ? "" : undefined}
    >
      {playbackStream && !omitPlayback ? (
        <div className={cn("meet-peer-tile__media", !showRemoteVideo && "sr-only")}>
          <MeetStreamVideo
            stream={playbackStream}
            mirrored={mirrored}
            muted={playbackMuted}
            onPresentationViable={showRemoteVideo ? onPresentationViable : undefined}
            onFirstFrame={showRemoteVideo && !self && !away ? onFirstFrame : undefined}
            onFramesFlowing={cameraAnnouncedOff && !self && !away ? setCameraBack : undefined}
            onFramesStalled={watchesStall ? setStalled : undefined}
            className={cn(
              "meet-peer-tile__stream h-full w-full",
              !showRemoteVideo && "pointer-events-none absolute h-px w-px opacity-0",
              showRemoteVideo && !remoteVideoOk && "meet-peer-tile__stream--hidden",
            )}
          />
        </div>
      ) : null}
      {showAvatarFill ? (
        <div className="meet-peer-tile__fill">
          {avatar}
          {identity}
        </div>
      ) : null}
      <Tag
        label={meetLabels.speaking}
        size="lg"
        icon={<span className="meet-peer-tile__speaking-dot" aria-hidden />}
        colors={{ backgroundColor: "var(--meet-live)", color: "var(--meet-live-foreground)" }}
        className="meet-peer-tile__speaking"
      />
      <Tag label={name} size="lg" className="meet-peer-tile__name" />
      {canToggleMute ? (
        <IconButton
          className={cn(
            "meet-peer-tile__control meet-peer-tile__mute",
            !micLiveUi && "meet-peer-tile__control--persistent",
          )}
          size="sm"
          variant="outline"
          icon={micLiveUi ? <Mic /> : <MicOff />}
          label={muteLabel}
          onClick={onMuteClick}
        />
      ) : (
        <span
          className={cn(
            "meet-peer-tile__control meet-peer-tile__mic-state",
            !micLiveUi && "meet-peer-tile__control--persistent",
          )}
          role="img"
          aria-label={micLiveUi ? meetLabels.micLive(name) : meetLabels.micMuted(name)}
        >
          {micLiveUi ? <Mic /> : <MicOff />}
        </span>
      )}
      <IconButton
        className={cn(
          "meet-peer-tile__control meet-peer-tile__pin",
          pinned && "meet-peer-tile__control--persistent",
        )}
        size="sm"
        variant="outline"
        active={pinned}
        icon={<Pin />}
        label={pinned ? meetLabels.unpinParticipant(name) : meetLabels.pinParticipant(name)}
        aria-pressed={pinned}
        onClick={onPinClick}
      />
    </div>
  );
}
