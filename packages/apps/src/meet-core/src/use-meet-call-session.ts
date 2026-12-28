import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useMeetRelayAdminRef } from "@/meet-core/src/use-meet-relay-admin";
import { usePresenceStoreContext } from "@/presence-core/src/presence-provider";
import { presentMeetRelayOutcome } from "@/meet-core/src/meet-relay-present";
import { parseUrlList } from "@/lib/rtc/config";
import { isRtcDebugEnabled } from "@/lib/rtc/debug";
import { rtcLog } from "@/lib/rtc/log";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";
import type { MeetRemotePeer } from "@/meet-core/src/meet-call-types";
import { acceptMeetDataChat } from "@/meet-core/src/meet-data-chat";
import { buildMeetControlMessage } from "@/meet-core/src/meet-control-messages";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { createMeetPokeGate, handleMeetDataFrame } from "@/meet-core/src/meet-poll-poke";
import { shouldAcceptMeetOffer, shouldConnectMeetPeer } from "@/meet-core/src/meet-rtc-peers";
import type { MeetCallStore } from "@/meet-core/src/meet-call-store";
import type { MeetAPIOperations, MeetRtcSettings } from "@/lib/models/meet-types";
import { useMeetInboundMediaHints } from "@/meet-core/src/use-meet-inbound-media-hints";
import { useMeetLocalMedia } from "@/meet-core/src/use-meet-local-media";
import { useMeetPollHandler } from "@/meet-core/src/use-meet-poll-handler";
import { useMeetRtc } from "@/meet-core/src/use-meet-rtc";
import { useMeetSendEncoding } from "@/meet-core/src/use-meet-send-encoding";
import { keepMeetPeersIfSame, meetStreamSignature } from "@/meet-core/src/meet-remote-peers-equal";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";

export type UseMeetCallSessionArgs = {
  room: MeetRoomState;
  rtc: MeetRtcSettings;
  operations?: MeetAPIOperations;
  isGuestSession: boolean;
  leaveRef: MutableRefObject<null | ((opts?: { preserveEndedMessage?: boolean }) => Promise<void>)>;
  /** Suite-level store: RTC session + local media survive route unmounts. */
  callStore?: MeetCallStore;
};

function localMediaState(room: MeetRoomState) {
  return room.statusRef.current === "in-call"
    ? {
        mic: room.micOnRef.current,
        camera: room.videoOnRef.current,
        screen: room.screenOnRef.current,
        // A newcomer learns that the share is paused (#2938).
        ...(room.screenOnRef.current && room.screenPausedRef.current ? { screenPaused: true } : {}),
      }
    : null;
}

function recordDisclosedMedia(
  room: MeetRoomState,
  peerId: string,
  state: Parameters<MeetRoomState["peerDisclosedMediaRef"]["current"]["set"]>[1],
) {
  room.peerDisclosedMediaRef.current.set(peerId, state);
  room.refreshPeersRef.current();
}

// Media posts go out one at a time, so the mailbox order is the call order, and
// the pause flag is read when a post goes out, not when it was queued.
function useAnnounceMediaPresence(
  room: MeetRoomState,
  operationsRef: MutableRefObject<MeetAPIOperations | undefined>,
  meetRtc: ReturnType<typeof useMeetRtc>,
) {
  const mediaPostTailRef = useRef<Promise<void>>(Promise.resolve());
  return useCallback(
    (mic: boolean, camera: boolean, screen?: boolean): Promise<void> => {
      const post = async (): Promise<void> => {
        if (!operationsRef.current || !room.roomCodeRef.current || !room.selfIdRef.current) return;
        if (room.statusRef.current !== "in-call") return;
        const screenOnNow = screen ?? room.screenOnRef.current;
        try {
          await operationsRef.current.chat({
            room: room.roomCodeRef.current,
            from: room.selfIdRef.current,
            text: buildMeetControlMessage({
              kind: "media",
              mic,
              camera,
              screen: screenOnNow,
              ...(screenOnNow && room.screenPausedRef.current ? { screenPaused: true } : {}),
            }),
            sessionKey: meetRtc.getSessionKey() ?? undefined,
          });
        } catch {
          // Best-effort; peers may still infer from tracks or RTP stats.
        }
      };
      const next = mediaPostTailRef.current.then(post);
      mediaPostTailRef.current = next;
      return next;
    },
    // Room fields are read via refs; omit the room object to keep this callback stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [meetRtc],
  );
}

export function useMeetCallSession({
  room,
  rtc,
  operations,
  isGuestSession,
  leaveRef,
  callStore,
}: UseMeetCallSessionArgs) {
  const toast = useAppToast();
  const adminRef = useMeetRelayAdminRef(isGuestSession);
  const presence = usePresenceStoreContext();
  const cameraBlockedRef = useRef(false);
  const [cameraSendingDisabled, setCameraSendingDisabled] = useState(false);
  const [relayTiles, setRelayTiles] = useState<Readonly<Record<string, string>>>({});
  const operationsRef = useRef(operations);
  operationsRef.current = operations;

  const meetRtcRef = useRef<ReturnType<typeof useMeetRtc> | null>(null);
  const pokeGateRef = useRef(createMeetPokeGate());
  const muteMicRef = useRef<null | (() => boolean)>(null);
  const getLocalStreamRef = useRef<() => MediaStream | null>(() => null);

  const debugRtc = useCallback(
    (event: string, payload: Record<string, unknown> = {}) => {
      rtcLog({ channel: "meet", peerId: room.selfIdRef.current }, event, payload);
    },
    [room.selfIdRef],
  );

  const handlePollData = useMeetPollHandler({
    selfIdRef: room.selfIdRef,
    statusRef: room.statusRef,
    roomCodeRef: room.roomCodeRef,
    displayNameRef: room.displayNameRef,
    waitingForAdmissionRef: room.waitingForAdmissionRef,
    rosterRef: room.rosterRef,
    signalingRosterRef: room.signalingRosterRef,
    participantRosterDiffReadyRef: room.participantRosterDiffReadyRef,
    peerNamesRef: room.peerNamesRef,
    peerDisclosedMediaRef: room.peerDisclosedMediaRef,
    refreshPeersRef: room.refreshPeersRef,
    leaveRef,
    meetRtcRef,
    muteMicRef,
    viewerSeesAccounts: !isGuestSession,
    setKnockers: room.setKnockers,
    setEndedMessage: room.setEndedMessage,
    setStatus: room.setStatus,
    setStartedAt: room.setStartedAt,
    setWaitingForAdmission: room.setWaitingForAdmission,
    setChatMessages: room.setChatMessages,
  });

  const guestSignalingFetch = useMemo(
    () => (isGuestSession ? operations?.guestSignalingFetch?.() : undefined),
    [isGuestSession, operations],
  );

  // Settings in force. The bootstrap value is a guest's fallback until the join
  // session key lets the mesh read the real room configuration (#1219).
  const [effectiveRtc, setEffectiveRtc] = useState<MeetRtcSettings>(rtc);
  useEffect(() => {
    setEffectiveRtc(rtc);
  }, [rtc]);

  const meetRtc = useMeetRtc({
    rtcSettings: effectiveRtc,
    refreshRtcSettings: async ({ sessionKey }) => {
      const roomCode = room.roomCodeRef.current;
      const read = operationsRef.current?.rtcSettings;
      if (!roomCode || !read) return null;
      // `fetchRtcSettings` answers a non-OK response with fallback defaults
      // rather than throwing; that is "no answer", not "no STUN configured".
      const next = await read({ room: roomCode, sessionKey });
      return next.source === "fallback" ? null : next;
    },
    onRtcSettings: (settings) => setEffectiveRtc({ ...settings, source: "server" }),
    persistentSessionRef: callStore?.rtcSessionRef,
    signalingFetch: guestSignalingFetch,
    getLocalStream: () => getLocalStreamRef.current(),
    onLinkChange: () => room.refreshPeersRef.current(),
    onPollData: handlePollData,
    shouldConnectToPeer: (peer: RtcPeerDescriptor) =>
      shouldConnectMeetPeer(peer, room.selfIdRef.current, room.waitingForAdmissionRef.current),
    shouldHandleRtcSignals: () => !room.waitingForAdmissionRef.current,
    // The lobby is not the call: a knocker's offer is dropped here too, not
    // only by the server, so a forged or racing one is never answered.
    shouldAcceptOffer: (from: string) =>
      shouldAcceptMeetOffer(room.signalingRosterRef.current, from),
    onPeerRemoved: (peerId, name) => {
      room.peerNamesRef.current.delete(peerId);
      room.peerInboundSampleRef.current.delete(peerId);
      room.peerMediaHintRef.current.delete(peerId);
      room.peerDisclosedMediaRef.current.delete(peerId);
      room.refreshPeersRef.current();
      if (
        room.statusRef.current === "in-call" &&
        peerId !== room.selfIdRef.current &&
        room.selfIdRef.current
      ) {
        toast.show(meetLabels.participantLeft(name), { severity: "info" });
      }
    },
    onConnectionFailed: (_peerId, peerName) => {
      room.setError(`Connection to ${peerName} failed.`);
    },
    onPollError: (error) => {
      const message = error instanceof Error ? error.message : "Could not poll room updates.";
      debugRtc("poll-failed", { message });
      room.setError(message);
    },
    // A newcomer learns our mic and camera on the call data channel, not from
    // one HTTP post per connection (#2542). Join and toggles still post once.
    mediaState: () => localMediaState(room),
    onMeetData: (remoteId, raw) => {
      handleMeetDataFrame({
        raw,
        gate: pokeGateRef.current,
        onKick: () => meetRtcRef.current?.kickPoll(),
        onChat: (chatRaw) =>
          acceptMeetDataChat({
            remoteId,
            raw: chatRaw,
            selfPeerId: room.selfIdRef.current,
            peerNames: room.peerNamesRef.current,
            setChatMessages: room.setChatMessages,
            onMediaState: (peerId, state) => recordDisclosedMedia(room, peerId, state),
          }),
      });
    },
    onRelayOutcome: (remoteId, name, outcome) => {
      const selfId = room.selfIdRef.current;
      const displayName = remoteId === selfId ? (room.displayNameRef.current ?? name) : name;
      const presented = presentMeetRelayOutcome({
        selfId,
        remoteId,
        name: displayName,
        outcome: outcome.outcome,
        admin: adminRef.current,
      });
      if (presented.toast) toast.show(presented.toast, { severity: "warning" });
      const { tile } = presented;
      if (tile) setRelayTiles((current) => ({ ...current, [tile.peerId]: tile.message }));
    },
    cameraWanted: () => room.videoOnRef.current && !cameraBlockedRef.current,
    onVideoLimits: (limits) => {
      const blocked = limits.maxVideoProfile === "audio";
      cameraBlockedRef.current = blocked;
      setCameraSendingDisabled(blocked);
      if (blocked) room.setVideoOn(false);
    },
  });
  meetRtcRef.current = meetRtc;
  const { lowData, setLowData } = useMeetSendEncoding(meetRtc);

  useEffect(() => {
    if (!presence) return;
    return presence.subscribeMeetJoinHint((hintRoom) => {
      if (hintRoom !== room.roomCodeRef.current) return;
      meetRtcRef.current?.kickPoll();
    });
  }, [presence, room.roomCodeRef]);

  useEffect(() => {
    debugRtc("controller-init", {
      rtcDebugEnabled: isRtcDebugEnabled(),
      stunCount: parseUrlList(effectiveRtc.stunUrls, "stun").length,
      forceRelay: effectiveRtc.forceRelay,
      turnAvailable: effectiveRtc.turnAvailable,
      rtcSource: effectiveRtc.source ?? "unknown",
    });
  }, [debugRtc, effectiveRtc]);

  const refreshPeers = useCallback(() => {
    const next: MeetRemotePeer[] = [];
    const selfId = room.selfIdRef.current ?? meetRtc.getMyId();
    for (const id of meetRtc.getPeerIds()) {
      if (selfId && id === selfId) continue;
      const pc = meetRtc.getPeerConnection(id);
      const stream = meetRtc.getRemoteStream(id);
      const connectionState = pc?.connectionState ?? "new";
      const connected = connectionState === "connected";
      next.push({
        id,
        name: room.peerNamesRef.current.get(id) ?? "Peer",
        stream,
        streamSignature: meetStreamSignature(stream),
        connectionState,
        remoteMedia: connected ? (room.peerMediaHintRef.current.get(id) ?? null) : null,
        disclosedMedia: room.peerDisclosedMediaRef.current.get(id) ?? null,
      });
    }
    room.setPeers(keepMeetPeersIfSame(next));
    // Room setters/refs are stable; omit the room object to avoid recreating refreshPeers every render.
  }, [meetRtc]);
  room.refreshPeersRef.current = refreshPeers;

  const announceMediaPresence = useAnnounceMediaPresence(room, operationsRef, meetRtc);

  const {
    localVideoRef,
    screenPreviewStream,
    audioInputs,
    audioOutputs,
    videoInputs,
    selectedMicId,
    selectedCamId,
    ensureLocalMedia,
    stopLocalMedia,
    toggleMic,
    muteMic,
    toggleVideo,
    toggleScreenShare,
    startScreenShare,
    stopScreenShare,
    switchMic,
    switchCamera,
    getLocalStream,
  } = useMeetLocalMedia({
    meetRtc,
    mediaHolders: callStore
      ? {
          localStream: callStore.localStreamRef,
          screenStream: callStore.screenStreamRef,
          cameraTrack: callStore.cameraTrackRef,
          selectedMicId: callStore.selectedMicIdRef,
          selectedCamId: callStore.selectedCamIdRef,
        }
      : undefined,
    micOn: room.micOn,
    videoOn: room.videoOn,
    screenOn: room.screenOn,
    setMicOn: room.setMicOn,
    setVideoOn: room.setVideoOn,
    setScreenOn: room.setScreenOn,
    setError: room.setError,
    announceMediaPresence,
    cameraBlockedRef,
    micOnRef: room.micOnRef,
    videoOnRef: room.videoOnRef,
    screenOnRef: room.screenOnRef,
  });
  getLocalStreamRef.current = getLocalStream;
  muteMicRef.current = muteMic;
  // Mini-player (outside `/meet`) calls the same toggles so mic/camera stay in sync.
  if (callStore) {
    callStore.toggleMicRef.current = toggleMic;
    callStore.toggleVideoRef.current = toggleVideo;
  }

  const announceMediaPresenceEnterInCall = useCallback(() => {
    void announceMediaPresence(room.micOnRef.current, room.videoOnRef.current);
  }, [announceMediaPresence, room.micOnRef, room.videoOnRef]);

  // The provider posts a share pause or resume through this, also after `/meet` unmounts.
  if (callStore) {
    callStore.announceMediaRef.current = announceMediaPresenceEnterInCall;
  }

  useMeetInboundMediaHints({
    enabled: room.status === "in-call",
    meetRtc,
    refs: room,
    refreshPeers,
    onEnterInCall: announceMediaPresenceEnterInCall,
  });

  useEffect(() => {
    if (room.status === "in-call") return;
    room.peerDisclosedMediaRef.current.clear();
    room.refreshPeersRef.current();
  }, [room.status, room.peerDisclosedMediaRef, room.refreshPeersRef]);

  useEffect(() => {
    const node = localVideoRef.current;
    if (!node) return;
    const stream = getLocalStream();
    node.srcObject = stream;
  }, [getLocalStream, localVideoRef, room.status, room.videoOn, room.screenOn]);

  return {
    meetRtc,
    operationsRef,
    debugRtc,
    ensureLocalMedia,
    stopLocalMedia,
    getLocalStream,
    localVideoRef,
    screenPreviewStream,
    audioInputs,
    audioOutputs,
    videoInputs,
    selectedMicId,
    selectedCamId,
    toggleMic,
    toggleVideo,
    toggleScreenShare,
    startScreenShare,
    stopScreenShare,
    cameraSendingDisabled,
    lowData,
    setLowData,
    relayTiles,
    switchMic,
    switchCamera,
  };
}

export type MeetCallSessionState = ReturnType<typeof useMeetCallSession>;
