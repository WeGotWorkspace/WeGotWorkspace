import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { CALENDAR_MEET_LINK_KEY } from "@/lib/meetings/calendar-meet-link";
import { createMeetAppBootstrap } from "@/lib/api/mock/meet-bootstrap";
import { createCalendarAppBootstrap } from "@/lib/api/mock/calendar-bootstrap";
import { createMeetChatOperations } from "@/lib/api/mock/meet-chat-operations";
import { loadMockChatImage } from "@/lib/api/mock/meet-chat-images";
import { ChatImageLoaderProvider } from "@/chat-ui/src/chat-message-images";
import type { JmapCalendarEvent } from "@/lib/jmap-client";
import type { MeetCallStageLayout } from "@/meet-core/src/meet-call-stage-layout";
import type { MeetCallStageRoomProps } from "@/meet-core/src/meet-call-stage";
import type { MeetUpcomingMeeting } from "@/meet-core/src/meet-calendar-meeting";
import { MeetWorkspace } from "@/meet-core/src/meet-workspace";
import { MeetCallMiniPlayer } from "@/meet-core/src/meet-call-mini-player";
import { MeetCallProvider } from "@/meet-core/src/meet-call-provider";
import { createMeetCallStore, type MeetCallStore } from "@/meet-core/src/meet-call-store";
import type { MeetRemotePeer } from "@/meet-core/src/meet-call-types";
import { meetLabels } from "@/meet-core/src/meet-labels";
import {
  createMeetStoryController,
  STORY_MEET_DEVICES,
  STORY_MEET_MICROPHONES,
  STORY_MEET_SPEAKERS,
} from "@/meet-core/stories/meet-pane-stories.fixtures";
import {
  storyMixCaptions,
  storyMixPeers,
  useStoryMixStreams,
  useStorySelfCamera,
  type StoryPeerKind,
} from "@/meet-core/stories/meet-peer-mix.fixtures";
import { STORY_NOOP } from "@/meet-core/stories/meet-story-shared";

export type MeetWorkspaceStoryArgs = {
  initialChannelId?: string;
  initialCallLayout?: MeetCallStageLayout;
  /**
   * Live session owner. When this differs from the open conversation, joined
   * chrome stays on the owner (#836).
   */
  liveCallChannelId?: string | null;
  /** Pins selection the way `/meet/channels/{id}` does, so a parked call does not steal the route. */
  routeChannelId?: string | null;
  initialThreadId?: string | null;
  initialVideoOn?: boolean;
  /** Mock-tier typing fixture (channel id -> directory user ids). */
  typingByChannel?: Record<string, string[]>;
  /** Mock-tier knock fixture (chunk I): non-members waiting on the knock path. */
  initialKnockers?: { id: string; name: string }[];
  /** Start with this user knocking — waiting to be let in (chunk I). */
  initialWaitingForAdmission?: boolean;
  /** Room link with no matching channel. Selection stays empty. */
  unmatchedAdHocRoom?: string | null;
  upcomingMeetings?: MeetUpcomingMeeting[];
  onJoinUpcomingMeeting?: (href: string) => void;
  /** The viewer is in no Team: no colleagues in the directory and no own Teams (#1924). */
  noTeam?: boolean;
  /** Who is in the call, one remote person per entry (moving test pictures); default: three people without video. */
  peerMix?: StoryPeerKind[];
  /** The story's own camera on, as a phone (portrait) or laptop (landscape) test picture. */
  selfCamera?: "phone" | "desktop";
  /**
   * Mount the suite call store the way the live app does (above the router),
   * with the suite's mini-player: it shows once the call is parked (another
   * channel on screen).
   */
  suiteCall?: boolean;
};

export const STORY_UPCOMING_MEETINGS: MeetUpcomingMeeting[] = [
  {
    id: "up-planning",
    title: "Sprint planning",
    startLabel: "2:00 PM",
    href: "/meet?room=aaaa-bbbb-cccc",
  },
  {
    id: "up-demo",
    title: "Demo",
    startLabel: "4:30 PM",
    href: "/meet?room=dddd-eeee-ffff",
  },
];

function storyMeetEvent(
  id: string,
  title: string,
  href: string,
  start = "2033-01-12T14:00:00",
): JmapCalendarEvent {
  return {
    "@type": "Event",
    id,
    uid: `urn:uuid:${id}`,
    calendarIds: { default: true },
    title,
    start,
    duration: "PT30M",
    timeZone: "Etc/UTC",
    links: {
      [CALENDAR_MEET_LINK_KEY]: { "@type": "Link", href, rel: "describedby" },
    },
  };
}

const STORY_CALENDAR_EVENTS: JmapCalendarEvent[] = [
  storyMeetEvent("cal-standup", "Standup", "/meet/meetings/h8y8-ewp6-al8n"),
  storyMeetEvent("up-planning", "Sprint planning", "/meet?room=aaaa-bbbb-cccc"),
  storyMeetEvent("up-demo", "Demo", "/meet?room=dddd-eeee-ffff", "2033-01-12T16:30:00"),
];

const STORY_BAR_PEERS = [
  {
    id: "felix.bauer",
    name: "Felix Bauer",
    stream: null,
    connectionState: "connected" as const,
    remoteMedia: null,
    disclosedMedia: { camera: false, mic: true },
  },
  {
    id: "maya.lindqvist",
    name: "Maya Lindqvist",
    stream: null,
    connectionState: "connected" as const,
    remoteMedia: null,
    disclosedMedia: { camera: false, mic: false },
  },
  {
    id: "jonas.pereira",
    name: "Jonas Pereira",
    stream: null,
    connectionState: "connected" as const,
    remoteMedia: null,
    disclosedMedia: { camera: false, mic: false },
  },
];

function useMeetWorkspaceCallRoom(
  videoOn: boolean,
  setVideoOn: Dispatch<SetStateAction<boolean>>,
  initialKnockers: { id: string; name: string }[] = [],
  initialWaitingForAdmission = false,
  mix: {
    peers: MeetRemotePeer[];
    relayTiles: Record<string, string>;
    self: MediaStream | null;
  } | null = null,
): MeetCallStageRoomProps {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const [activeSpeaker, setActiveSpeaker] = useState(STORY_MEET_SPEAKERS[0]!.id);
  const [activeCamera, setActiveCamera] = useState(STORY_MEET_DEVICES[0]!.id);
  const [activeMic, setActiveMic] = useState(STORY_MEET_MICROPHONES[0]!.id);
  const [micOn, setMicOn] = useState(true);
  // Knock fixtures stay stateful so admit/deny/cancel interactions play out.
  const [knockers, setKnockers] = useState(initialKnockers);
  const [waitingForAdmission, setWaitingForAdmission] = useState(initialWaitingForAdmission);
  const resolveKnocker = async (peerId: string) => {
    setKnockers((current) => current.filter((entry) => entry.id !== peerId));
  };
  const peers = mix?.peers ?? STORY_BAR_PEERS;
  const controller = createMeetStoryController(localVideoRef, {
    peers: waitingForAdmission ? [] : peers,
    ...(mix ? { relayTiles: mix.relayTiles } : {}),
    ...(mix?.self ? { getLocalStream: () => mix.self } : {}),
    micOn,
    videoOn,
    setVideoOn,
    toggleMic: () => setMicOn((on) => !on),
    toggleVideo: () => setVideoOn((on) => !on),
    switchCamera: async (deviceId) => setActiveCamera(deviceId),
    switchMic: async (deviceId) => setActiveMic(deviceId),
    knockers,
    waitingForAdmission,
    admitKnocker: resolveKnocker,
    denyKnocker: resolveKnocker,
    leave: async () => setWaitingForAdmission(false),
    inCall: !waitingForAdmission,
    status: waitingForAdmission ? "waiting" : "in-call",
  });
  return {
    controller,
    displayName: controller.displayName,
    hasSignedInIdentity: true,
    participantCount: waitingForAdmission ? 0 : peers.length + 1,
    callExitLabel: meetLabels.leaveCall,
    callExitTitle: meetLabels.leaveCallTitle,
    callExitDescription: meetLabels.leaveCallDescription,
    cameras: STORY_MEET_DEVICES,
    microphones: STORY_MEET_MICROPHONES,
    speakers: STORY_MEET_SPEAKERS,
    activeCamera,
    activeMic,
    activeSpeaker,
    onSpeakerChange: setActiveSpeaker,
    onCopyLink: STORY_NOOP,
    onToastInfo: STORY_NOOP,
    onToastError: STORY_NOOP,
  };
}

export function MeetWorkspaceStoryHarness({
  initialChannelId,
  initialCallLayout = "collapsed",
  liveCallChannelId,
  routeChannelId,
  initialThreadId = null,
  initialVideoOn = false,
  typingByChannel,
  initialKnockers,
  initialWaitingForAdmission = false,
  unmatchedAdHocRoom = null,
  upcomingMeetings = STORY_UPCOMING_MEETINGS,
  onJoinUpcomingMeeting,
  noTeam = false,
  peerMix,
  selfCamera,
  suiteCall = false,
}: MeetWorkspaceStoryArgs) {
  const mixStreams = useStoryMixStreams(peerMix);
  const selfStream = useStorySelfCamera(selfCamera);
  const bootstrap = useMemo(() => {
    const base = createMeetAppBootstrap();
    if (!noTeam) return base;
    const self = base.session.user.username;
    return {
      ...base,
      data: {
        ...base.data,
        directory: (base.data.directory ?? []).filter((principal) => principal.id === self),
        groups: [],
      },
    };
  }, [noTeam]);
  const calendarBootstrap = useMemo(() => createCalendarAppBootstrap(), []);
  const [videoOn, setVideoOn] = useState(initialVideoOn || Boolean(selfCamera));
  useEffect(() => {
    setVideoOn(initialVideoOn || Boolean(selfCamera));
  }, [initialVideoOn, selfCamera]);
  const operations = useMemo(() => {
    const base = createMeetChatOperations({
      channels: bootstrap.data.channels ?? [],
      messages: bootstrap.data.messages ?? [],
      unfurl: bootstrap.data.unfurl,
      directory: bootstrap.data.directory,
      author: {
        id: bootstrap.session.user.username ?? "demo.user",
        displayName: bootstrap.session.user.displayName,
      },
    });
    return {
      ...base,
      startCall: async (channelId: string, options?: { video?: boolean }) => {
        if (options?.video === false) setVideoOn(false);
        await base.startCall?.(channelId, options);
      },
    };
  }, [bootstrap]);
  const mixPeers = useMemo(
    () => (peerMix ? (storyMixPeers(peerMix, mixStreams) as MeetRemotePeer[]) : null),
    [peerMix, mixStreams],
  );
  const callStageRoom = useMeetWorkspaceCallRoom(
    videoOn,
    setVideoOn,
    initialKnockers,
    initialWaitingForAdmission,
    mixPeers
      ? { peers: mixPeers, relayTiles: storyMixCaptions(peerMix ?? []), self: selfStream }
      : null,
  );
  const suiteStore = useStorySuiteCallStore(
    suiteCall,
    mixPeers ?? (STORY_BAR_PEERS as MeetRemotePeer[]),
    selfStream,
    videoOn,
  );

  const workspace = (
    <ChatImageLoaderProvider value={loadMockChatImage}>
      <MeetWorkspace
        data={bootstrap.data}
        session={bootstrap.session}
        operations={operations}
        onLogout={() => {}}
        initialChannelId={initialChannelId}
        initialCallLayout={initialCallLayout}
        liveCallChannelId={liveCallChannelId}
        routeChannelId={routeChannelId}
        initialThreadId={initialThreadId}
        unmatchedAdHocRoom={unmatchedAdHocRoom}
        callStageRoom={callStageRoom}
        typingByChannel={typingByChannel}
        callParticipantsByChannel={{
          "channel-general": ["ada.lovelace", "grace.hopper", "alan.turing"],
        }}
        upcomingMeetings={upcomingMeetings}
        onJoinUpcomingMeeting={onJoinUpcomingMeeting}
        calendar={{
          calendars: calendarBootstrap.data.calendars,
          events: STORY_CALENDAR_EVENTS,
          createEvent: async (draft) => ({
            "@type": "Event",
            id: "story-created",
            uid: "urn:uuid:story-created",
            calendarIds: { [draft.calendarId]: true },
            title: draft.title,
            start: draft.start,
            duration: draft.duration,
            links: draft.links,
          }),
          patchEvent: async (id, patch) => ({
            "@type": "Event",
            id,
            uid: `urn:uuid:${id}`,
            calendarIds: { default: true },
            title: typeof patch.title === "string" ? patch.title : "Meeting",
            start: typeof patch.start === "string" ? patch.start : "2033-01-12T14:00:00",
            duration: typeof patch.duration === "string" ? patch.duration : "PT30M",
            links: patch.links ?? undefined,
          }),
          deleteEvent: async () => {},
          meetOperations: {
            roomStatus: async () => ({ reserved: true, active: false }),
            reserveRoom: async () => ({ reserved: true, active: false }),
            patchRoomExpiresAt: async () => ({ reserved: true, active: false }),
          },
          sessionUsername: bootstrap.session.user.username,
          sessionDisplayName: bootstrap.session.user.displayName,
          sessionEmail: bootstrap.session.user.email,
          workspaceOrigin: typeof window !== "undefined" ? window.location.origin : "",
        }}
      />
    </ChatImageLoaderProvider>
  );
  if (!suiteStore) return workspace;
  return (
    <MeetCallProvider store={suiteStore}>
      {workspace}
      <MeetCallMiniPlayer />
    </MeetCallProvider>
  );
}

/**
 * The suite call store, filled from the story's call: in a call, with the
 * story's people and camera. The workspace parks the call in it when another
 * channel is on screen, and the mini-player follows, as in the live app.
 */
function useStorySuiteCallStore(
  enabled: boolean,
  peers: MeetRemotePeer[],
  self: MediaStream | null,
  videoOn: boolean,
): MeetCallStore | null {
  const [store] = useState(() => {
    if (!enabled) return null;
    const made = createMeetCallStore();
    made.setStatus("in-call");
    made.setSelfId("self-story");
    made.setDisplayName("Demo User");
    made.setMicOn(true);
    made.setStartedAt(Date.now() - 754_000);
    made.setLiveCallChannelId("channel-design");
    made.setCallLabel("#design");
    return made;
  });
  useEffect(() => {
    if (!store) return;
    store.setPeers(peers);
    store.setVideoOn(videoOn);
    store.localStreamRef.current = self;
  }, [store, peers, self, videoOn]);
  return store;
}
