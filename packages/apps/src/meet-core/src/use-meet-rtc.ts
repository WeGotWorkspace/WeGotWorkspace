import { useCallback, useMemo, useRef } from "react";
import type { HttpSignalingFetch, HttpSignalingPollResult } from "@/lib/rtc/signaling/http-client";
import type { RtcPeerDescriptor, RtcSettings } from "@/lib/rtc/types";
import type { MeetRoomChatMessage } from "@/lib/rtc/session/meet-room-chat";
import type { RelayRequestOutcome } from "@/lib/rtc/session/relay-request";
import type { MeetMediaState } from "@/meet-core/src/meet-data-chat";
import type { MeetEncodingPrefs } from "@/meet-core/src/meet-send-encoding";
import { MeetRtcSession } from "@/meet-core/src/meet-rtc-session";
import type { VideoLimits } from "@/meet-core/src/meet-video-sender";

export type UseMeetRtcOptions = {
  rtcSettings: RtcSettings;
  signalingFetch?: HttpSignalingFetch;
  getLocalStream: () => MediaStream | null;
  onLinkChange: () => void;
  onPollData: (data: HttpSignalingPollResult) => void | Promise<void>;
  shouldConnectToPeer: (peer: RtcPeerDescriptor) => boolean;
  shouldHandleRtcSignals: () => boolean;
  /** Offer gate: a knocker or an id outside the roster is never answered. */
  shouldAcceptOffer?: (from: string) => boolean;
  onPeerRemoved: (remoteId: string, name: string, reason: "bye" | "roster") => void;
  onConnectionFailed: (remoteId: string, name: string) => void;
  onPollError: (error: unknown) => void;
  onPeerConnected?: (remoteId: string) => void;
  onRelayOutcome?: (remoteId: string, name: string, outcome: RelayRequestOutcome) => void;
  onVideoLimits?: (limits: VideoLimits) => void;
  cameraWanted?: () => boolean;
  /** Our camera stalled and opening it again gave up (#2959). */
  onCameraStopped?: () => void;
  /** Our share paused or resumed with this page's visibility (#2938). */
  onSharePaused?: (paused: boolean) => void;
  onMeetData?: (remoteId: string, data: string) => void;
  /** This tab's media state for a peer whose call data channel opens (#2542). */
  mediaState?: () => MeetMediaState | null;
  /** Guest path: read room ICE settings once the join returns a session key. */
  refreshRtcSettings?: (input: { sessionKey: string }) => Promise<RtcSettings | null>;
  onRtcSettings?: (settings: RtcSettings) => void;
  /**
   * Suite-level session holder (from `MeetCallStore`). When provided, the RTC
   * session survives route unmounts instead of living in a per-mount ref.
   */
  persistentSessionRef?: { current: MeetRtcSession | null };
};

function createSession(options: UseMeetRtcOptions): MeetRtcSession {
  return new MeetRtcSession({
    rtcSettings: options.rtcSettings,
    fetchImpl: options.signalingFetch,
    getLocalStream: options.getLocalStream,
    onLinkChange: options.onLinkChange,
    onPollData: options.onPollData,
    shouldConnectToPeer: options.shouldConnectToPeer,
    shouldHandleRtcSignals: options.shouldHandleRtcSignals,
    shouldAcceptOffer: options.shouldAcceptOffer,
    onPeerRemoved: options.onPeerRemoved,
    onConnectionFailed: options.onConnectionFailed,
    onPollError: options.onPollError,
    onPeerConnected: options.onPeerConnected,
    onRelayOutcome: options.onRelayOutcome,
    onVideoLimits: options.onVideoLimits,
    cameraWanted: options.cameraWanted,
    onCameraStopped: () => options.onCameraStopped?.(),
    onSharePaused: (paused) => options.onSharePaused?.(paused),
    onMeetData: options.onMeetData,
    mediaState: () => options.mediaState?.() ?? null,
    refreshRtcSettings: options.refreshRtcSettings,
    onRtcSettings: options.onRtcSettings,
  });
}

export function useMeetRtc(options: UseMeetRtcOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const localSessionRef = useRef<MeetRtcSession | null>(null);

  const getSessionRef = useCallback(
    () => optionsRef.current.persistentSessionRef ?? localSessionRef,
    [],
  );

  const requireSession = useCallback(() => {
    const session = getSessionRef().current;
    if (!session) {
      throw new Error("Meet RTC session is not active");
    }
    return session;
  }, [getSessionRef]);

  const join = useCallback(
    async (input: { room: string; peerId: string; name: string }) => {
      const sessionRef = getSessionRef();
      if (sessionRef.current) {
        await sessionRef.current.leave({ sendBye: false });
      }
      sessionRef.current = createSession(optionsRef.current);
      return sessionRef.current.join(input);
    },
    [getSessionRef],
  );

  const updateJoinName = useCallback(
    async (name: string) => {
      await requireSession().updateJoinName(name);
    },
    [requireSession],
  );

  const retryRoomPeerConnections = useCallback(() => {
    getSessionRef().current?.retryRoomPeerConnections();
  }, [getSessionRef]);

  const leave = useCallback(
    async (opts?: { sendBye?: boolean }) => {
      const sessionRef = getSessionRef();
      if (!sessionRef.current) return;
      await sessionRef.current.leave(opts);
      sessionRef.current = null;
    },
    [getSessionRef],
  );

  // Before the join there are no links yet: the join sends what the local
  // stream holds then, so a track opened in the lobby needs no replace.
  const replaceAudioTrack = useCallback(
    async (track: MediaStreamTrack) => {
      await getSessionRef().current?.replaceAudioTrack(track);
    },
    [getSessionRef],
  );

  const replaceVideoTrack = useCallback(
    async (track: MediaStreamTrack) => {
      await getSessionRef().current?.replaceVideoTrack(track);
    },
    [getSessionRef],
  );

  const getPeerConnection = useCallback(
    (remoteId: string) => getSessionRef().current?.getPeerConnection(remoteId) ?? null,
    [getSessionRef],
  );

  const getRemoteStream = useCallback(
    (remoteId: string) => getSessionRef().current?.getRemoteStream(remoteId) ?? null,
    [getSessionRef],
  );

  const getPeerIds = useCallback(
    () => getSessionRef().current?.getPeerIds() ?? [],
    [getSessionRef],
  );

  const getMyId = useCallback(() => getSessionRef().current?.getMyId() ?? null, [getSessionRef]);

  const getSessionKey = useCallback(
    () => getSessionRef().current?.getSessionKey() ?? null,
    [getSessionRef],
  );

  const kickPoll = useCallback(() => {
    getSessionRef().current?.kickPoll();
  }, [getSessionRef]);

  const sendPollPoke = useCallback(
    (remoteId: string) => {
      getSessionRef().current?.sendPollPoke(remoteId);
    },
    [getSessionRef],
  );

  const broadcastPollPoke = useCallback(() => {
    getSessionRef().current?.broadcastPollPoke();
  }, [getSessionRef]);

  const sendRoomChat = useCallback(
    (message: MeetRoomChatMessage) => {
      getSessionRef().current?.sendRoomChat(message);
    },
    [getSessionRef],
  );

  const setEncodingPrefs = useCallback(
    (prefs: Partial<MeetEncodingPrefs>) => {
      getSessionRef().current?.setEncodingPrefs(prefs);
    },
    [getSessionRef],
  );

  const broadcastMediaState = useCallback(() => {
    getSessionRef().current?.broadcastMediaState();
  }, [getSessionRef]);

  const isCameraSendingDisabled = useCallback(
    () => getSessionRef().current?.isCameraSendingDisabled() ?? false,
    [getSessionRef],
  );

  return useMemo(
    () => ({
      join,
      updateJoinName,
      retryRoomPeerConnections,
      leave,
      replaceAudioTrack,
      replaceVideoTrack,
      getPeerConnection,
      getRemoteStream,
      getPeerIds,
      getMyId,
      getSessionKey,
      kickPoll,
      sendPollPoke,
      broadcastPollPoke,
      sendRoomChat,
      setEncodingPrefs,
      isCameraSendingDisabled,
      broadcastMediaState,
    }),
    [
      broadcastMediaState,
      broadcastPollPoke,
      getMyId,
      getPeerConnection,
      getPeerIds,
      getRemoteStream,
      getSessionKey,
      isCameraSendingDisabled,
      join,
      kickPoll,
      leave,
      sendPollPoke,
      sendRoomChat,
      replaceAudioTrack,
      replaceVideoTrack,
      retryRoomPeerConnections,
      setEncodingPrefs,
      updateJoinName,
    ],
  );
}
