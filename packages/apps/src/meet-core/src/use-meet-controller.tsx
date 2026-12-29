import { useEffect, useRef } from "react";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import { useMeetCallStoreContext } from "@/meet-core/src/meet-call-provider";
import { isDisplayCaptureSupported } from "@/meet-core/src/meet-display-capture";
import type { MeetAPIOperations, MeetRtcSettings } from "@/lib/models/meet-types";
import { useMeetCallSession } from "@/meet-core/src/use-meet-call-session";
import { useMeetCameraStop } from "@/meet-core/src/use-meet-camera-stop";
import { meetCanModerateKnocks, useMeetMutations } from "@/meet-core/src/use-meet-mutations";
import { useMeetRoomState } from "@/meet-core/src/use-meet-room-state";

type UseMeetControllerArgs = {
  session: WorkspaceSession;
  defaultDisplayName: string;
  /** False while the live bootstrap loads and identity props are placeholders. */
  identityReady?: boolean;
  rtc: MeetRtcSettings;
  operations?: MeetAPIOperations;
  buildCallLink?: (roomCode: string) => string;
  onRoomChange?: (roomCode: string | null) => void;
};

/**
 * Meet workspace controller: composes room state, RTC/media session, and mutation slices.
 * UI shell state lives in useMeetWorkspaceShell.
 */
export function useMeetController({
  session,
  defaultDisplayName,
  identityReady,
  rtc,
  operations,
  buildCallLink,
  onRoomChange,
}: UseMeetControllerArgs) {
  // Suite-level store (live app): call + media survive route unmounts. Null in
  // mock/Storybook trees, where the per-mount fallbacks keep the old behavior.
  const callStore = useMeetCallStoreContext();
  const canModerateKnocks = meetCanModerateKnocks(session);
  // Leave the flag in place when Meet unmounts so a knock still chimes from the mini-player.
  useEffect(() => {
    callStore?.setCanModerateKnocks(canModerateKnocks);
  }, [callStore, canModerateKnocks]);
  const localLeaveRef = useRef<
    null | ((opts?: { preserveEndedMessage?: boolean }) => Promise<void>)
  >(null);
  const leaveRef = callStore?.leaveRef ?? localLeaveRef;

  const room = useMeetRoomState({
    defaultDisplayName,
    sessionDisplayName: session.user.displayName || "Guest",
    identityReady,
    buildCallLink,
    onRoomChange,
    callStore: callStore ?? undefined,
  });
  const isGuestSession = !session.user.username?.trim() && !session.user.email?.trim();

  const callSession = useMeetCallSession({
    room,
    rtc,
    operations,
    isGuestSession,
    leaveRef,
    callStore: callStore ?? undefined,
  });
  const cameraStop = useMeetCameraStop({
    room,
    announce: callSession.announceMediaPresence,
    ensureLocalMedia: callSession.ensureLocalMedia,
    getLocalStream: callSession.getLocalStream,
  });
  const mutations = useMeetMutations({
    room,
    session: callSession,
    canModerateKnocks: meetCanModerateKnocks(session),
    actingUsername: session.user.username,
    leaveRef,
    persistentCall: Boolean(callStore),
  });

  return {
    status: room.status,
    error: room.error,
    roomCode: room.roomCode,
    selfId: room.selfId,
    displayName: room.displayName,
    setDisplayName: room.setDisplayName,
    micOn: room.micOn,
    videoOn: room.videoOn,
    screenOn: room.screenOn,
    cameraStopped: cameraStop.cameraStopped,
    restartingCamera: cameraStop.restartingCamera,
    restartCamera: cameraStop.restartCamera,
    screenPreviewStream: callSession.screenPreviewStream,
    startedAt: room.startedAt,
    peers: room.peers,
    knockers: room.knockers,
    waitingForAdmission: room.waitingForAdmission,
    endedMessage: room.endedMessage,
    chatMessages: room.chatMessages,
    localVideoRef: callSession.localVideoRef,
    // Live local stream for tile-based stages (MeetCallBar/MeetCallExpanded);
    // read at render time — join/toggle state changes re-render consumers.
    getLocalStream: callSession.getLocalStream,
    audioInputs: callSession.audioInputs,
    audioOutputs: callSession.audioOutputs,
    videoInputs: callSession.videoInputs,
    selectedMicId: callSession.selectedMicId,
    selectedCamId: callSession.selectedCamId,
    ensureLocalMedia: callSession.ensureLocalMedia,
    startMeeting: mutations.startMeeting,
    joinRoom: mutations.joinRoom,
    requestJoin: mutations.requestJoin,
    admitKnocker: mutations.admitKnocker,
    denyKnocker: mutations.denyKnocker,
    mutePeer: mutations.mutePeer,
    endCallForAll: mutations.endCallForAll,
    leave: mutations.leave,
    sendChat: mutations.sendChat,
    toggleMic: callSession.toggleMic,
    toggleVideo: callSession.toggleVideo,
    setVideoOn: room.setVideoOn,
    toggleScreenShare: callSession.toggleScreenShare,
    startScreenShare: callSession.startScreenShare,
    stopScreenShare: callSession.stopScreenShare,
    cameraSendingDisabled: callSession.cameraSendingDisabled,
    lowData: callSession.lowData,
    setLowData: callSession.setLowData,
    relayTiles: callSession.relayTiles,
    canShareScreen: isDisplayCaptureSupported(),
    switchMic: callSession.switchMic,
    switchCamera: callSession.switchCamera,
    callLink: room.callLink,
    inCall: room.inCall,
    callActiveInAnotherTab: room.remoteCallActive,
  };
}
