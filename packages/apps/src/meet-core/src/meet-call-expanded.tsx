import { type ReactNode, useCallback, useRef, useState } from "react";
import { MessageSquare } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { meetCallBarMeta } from "@/meet-core/src/meet-call-bar";
import { MeetCallKnockQueue, MeetCallKnockWaiting } from "@/meet-core/src/meet-call-knock";
import { defaultMeetCallChatOpen } from "@/meet-core/src/meet-call-chat-panel";
import {
  meetCallPeerMicOn,
  meetCallPeerScreenSharing,
  type MeetCallSpotlightPeer,
} from "@/meet-core/src/meet-call-spotlight";
import { MEET_MINI_PLAYER_SPEECH_ON } from "@/meet-core/src/meet-mini-player-subject";
import { useMeetSpeechLevels } from "@/meet-core/src/use-meet-speech-levels";
import { meetEveryoneFits, meetTilesPerPage } from "@/meet-core/src/meet-visible-tiles";
import { MeetCallPagedGrid } from "@/meet-core/src/meet-call-paged-grid";
import { useMeetCallPages } from "@/meet-core/src/use-meet-call-pages";
import { useMeetTileBudget } from "@/meet-core/src/use-meet-tile-budget";
import type { MeetCallStageRoomProps } from "@/meet-core/src/meet-call-stage";
import { MeetCallToolbar } from "@/meet-core/src/meet-call-toolbar";
import { meetDeviceIdForOption } from "@/meet-core/src/meet-device-utils";
import { MeetCallAudioOnly } from "@/meet-core/src/meet-call-audio-only";
import { MeetRemoteAudio, remoteParticipantHasAudio } from "@/meet-core/src/meet-remote-audio";
import {
  useMeetStageDeviceClass,
  useMeetVisibleTiles,
} from "@/meet-core/src/use-meet-visible-tiles";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { remoteVideoSuppressed } from "@/meet-core/src/meet-video-sender";
import { MeetPeerTile } from "@/meet-core/src/meet-peer-tile";
import { MeetStreamVideo } from "@/meet-core/src/meet-stream-video";
import { cn } from "@/lib/utils";
import { useMeetElapsedLabel } from "@/meet-core/src/use-meet-elapsed-label";
import { WorkspaceSidebarToggle } from "@/workspace-shell/src/workspace-app-layout";

export type MeetCallExpandedProps = MeetCallStageRoomProps & {
  chat?: ReactNode;
  channelTitle?: string;
  onLeave?: () => void;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  chatOpen?: boolean;
  defaultChatOpen?: boolean;
  onToggleChat?: () => void;
  /** Sample speech for the speaking tag. Off while the stage is parked. */
  monitorSpeech?: boolean;
  /**
   * Tiles tell each sender how they show them (#2463). Off while the stage is
   * parked: nothing on it is shown, so every sender sends audio only (#2464).
   */
  reportViews?: boolean;
  className?: string;
};

function selfPeer(
  room: MeetCallStageRoomProps,
): MeetCallSpotlightPeer & { stream: MediaStream | null } {
  return {
    id: room.controller.selfId ?? "self",
    name: room.displayName,
    stream: room.controller.getLocalStream(),
    disclosedMedia: { camera: room.controller.videoOn, mic: room.controller.micOn },
  };
}

function tileCaption(peer: MeetCallSpotlightPeer, isSelf: boolean): string | undefined {
  if (!isSelf && meetCallPeerScreenSharing(peer)) return meetLabels.presenting;
  return undefined;
}

function MeetCallChatToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <IconButton
      onClick={onToggle}
      icon={<MessageSquare />}
      label={open ? meetLabels.toggleChatHide : meetLabels.toggleChatShow}
      size="md"
      variant="outline"
      active={open}
      aria-pressed={open}
    />
  );
}

export function MeetCallExpanded({
  chat: _chat,
  channelTitle,
  onLeave,
  sidebarOpen = false,
  onToggleSidebar,
  chatOpen: chatOpenProp,
  defaultChatOpen,
  onToggleChat,
  monitorSpeech = true,
  reportViews = true,
  className,
  ...room
}: MeetCallExpandedProps) {
  const [uncontrolledChatOpen, setUncontrolledChatOpen] = useState(
    () => defaultChatOpen ?? defaultMeetCallChatOpen(),
  );
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const chatOpen = chatOpenProp ?? uncontrolledChatOpen;
  const toggleChat = useCallback(() => {
    onToggleChat?.();
    if (chatOpenProp === undefined) setUncontrolledChatOpen((open) => !open);
  }, [chatOpenProp, onToggleChat]);
  const self = selfPeer(room);
  const remotes = room.controller.peers;
  const sharing = room.controller.screenOn;
  const waitingForAdmission = room.controller.waitingForAdmission;
  const speechSamplesRef = useRef<Readonly<Record<string, number>>>({});
  // The body only mounts once admitted, so measure it through a callback ref.
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const deviceClass = useMeetStageDeviceClass(body);
  // Remote video tiles on screen, for the tile budget's next sample.
  const shownTilesRef = useRef(0);
  const budget = useMeetTileBudget({
    active: reportViews && !waitingForAdmission,
    root: body,
    shownRef: shownTilesRef,
  });
  const perPage = meetTilesPerPage(deviceClass, budget);
  const remoteIds = remotes.map((peer) => peer.id);
  const peers = [self, ...remotes];
  const pinnedPeer = pinnedId ? (peers.find((peer) => peer.id === pinnedId) ?? null) : null;
  // A remote screen share takes the featured area for every viewer, pinned or
  // not. The local share wins over a remote one; a pin takes the area once
  // no one shares.
  const presenter = sharing ? null : (remotes.find(meetCallPeerScreenSharing) ?? null);
  const featuredPeer = sharing ? null : (presenter ?? pinnedPeer);
  const showFilmstrip = sharing || featuredPeer != null;
  // A speaking flip only re-renders the stage while the audio-only list (which
  // sorts by speech) is shown; otherwise it is written into the tiles' DOM.
  const publishSpeech = showFilmstrip && !meetEveryoneFits(remotes.length, perPage);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const showSpeaking = useCallback((next: Readonly<Record<string, number>>) => {
    for (const tile of stageRef.current?.querySelectorAll<HTMLElement>("[data-speech-id]") ?? []) {
      const id = tile.dataset.speechId ?? "";
      tile.toggleAttribute("data-speaking", (next[id] ?? 0) >= MEET_MINI_PLAYER_SPEECH_ON);
    }
  }, []);
  const levels = useMeetSpeechLevels(
    [
      {
        id: self.id,
        stream: self.stream,
        enabled: room.controller.micOn,
      },
      ...remotes.map((peer) => ({
        id: peer.id,
        stream: peer.stream ?? null,
        enabled: meetCallPeerMicOn(peer),
      })),
    ],
    monitorSpeech && !waitingForAdmission,
    // Tiles and the visible-tiles choice only need "speaking or not".
    {
      threshold: MEET_MINI_PLAYER_SPEECH_ON,
      samplesRef: speechSamplesRef,
      onChange: showSpeaking,
      publish: publishSpeech,
    },
  );
  // Knocker-side wait state replaces the grid. Members admit from the lobby
  // banner; guests never moderate knocks.
  const knockers = room.hasSignedInIdentity && !waitingForAdmission ? room.controller.knockers : [];
  const cancelKnock = useCallback(() => {
    onLeave?.();
    void room.controller.leave();
    // Both paths reset the same session state; the double leave is idempotent.
  }, [onLeave, room.controller]);
  // The grid shows everyone, in pages of at most `perPage` people (#2815);
  // the speaker and the pinned person stay on the page the user looks at.
  const grid = useMeetCallPages({
    remoteIds: showFilmstrip ? [] : remoteIds,
    perPage,
    pinnedId: pinnedPeer && pinnedPeer.id !== self.id ? pinnedPeer.id : null,
    levelsRef: speechSamplesRef,
  });
  // Beside a share or a pin, only a limited number of remote people get video
  // in the filmstrip; the pinned person and the presenter always do. Everyone
  // else is audio only.
  const visibleIds = useMeetVisibleTiles({
    remoteIds: showFilmstrip ? remoteIds : [],
    levels,
    levelsRef: speechSamplesRef,
    mandatory: [pinnedPeer?.id, presenter?.id].filter(
      (id): id is string => id != null && id !== self.id,
    ),
    deviceClass,
    budget,
  });
  const visibleSet = new Set(visibleIds);
  const shownRemotes = showFilmstrip ? remotes.filter((peer) => visibleSet.has(peer.id)) : [];
  const audioOnlyRemotes = showFilmstrip ? remotes.filter((peer) => !visibleSet.has(peer.id)) : [];
  shownTilesRef.current = showFilmstrip
    ? shownRemotes.length + (featuredPeer && featuredPeer.id !== self.id ? 1 : 0)
    : (grid.pages[grid.current]?.length ?? 0);
  const renderPeerTile = (peer: (typeof peers)[number], featured = false, offPage = false) => {
    const isSelf = peer.id === self.id;
    // The featured person is mounted in the featured area and again in the
    // filmstrip. Only the featured copy mounts the media element and plays
    // that peer's audio; the filmstrip copy keeps a presenter visible.
    const duplicate = featuredPeer?.id === peer.id;
    const filmstripCopy = duplicate && !featured;
    const playbackMuted = isSelf || filmstripCopy;
    // A pin is the request to see that person. It beats the low-data cap,
    // which only applies to unpinned filmstrip and grid tiles.
    const hideVideo =
      !isSelf && !featured && remoteVideoSuppressed(peer.id, remoteIds, room.controller.lowData);
    return (
      <MeetPeerTile
        name={peer.name}
        stream={peer.stream ?? null}
        userId={peer.id}
        self={isSelf}
        muted={playbackMuted}
        omitPlayback={filmstripCopy}
        remoteId={isSelf || !reportViews ? undefined : peer.id}
        featured={featured}
        offPage={offPage}
        spotlight={!showFilmstrip && peers.length === 1}
        speaking={(speechSamplesRef.current[peer.id] ?? 0) >= MEET_MINI_PLAYER_SPEECH_ON}
        pinned={peer.id === pinnedPeer?.id}
        onTogglePin={(next) => setPinnedId(next ? peer.id : null)}
        caption={room.controller.relayTiles[peer.id] ?? tileCaption(peer, isSelf)}
        remoteMedia={peer.remoteMedia}
        disclosedMedia={
          isSelf
            ? { camera: room.controller.videoOn, mic: room.controller.micOn }
            : peer.disclosedMedia
        }
        micOn={isSelf ? room.controller.micOn : undefined}
        onToggleMic={isSelf ? room.controller.toggleMic : undefined}
        onMuteParticipant={
          isSelf || !room.hasSignedInIdentity
            ? undefined
            : (muted) => void room.controller.mutePeer(peer.id, muted)
        }
        hideVideo={hideVideo}
      />
    );
  };
  // A presenter's small tile leads the filmstrip, so it stays in view on a phone.
  const stripOrder = presenter
    ? [presenter, self, ...shownRemotes.filter((peer) => peer.id !== presenter.id)]
    : [self, ...shownRemotes];
  const peerTiles = stripOrder.map((peer) => (
    <li key={peer.id} className="meet-call-stage__grid-item">
      {renderPeerTile(peer)}
    </li>
  ));
  if (audioOnlyRemotes.length > 0) {
    peerTiles.push(
      <li key="audio-only" className="meet-call-stage__grid-item">
        <MeetCallAudioOnly
          people={audioOnlyRemotes.map((peer) => ({
            id: peer.id,
            name: peer.name,
            speaking: (levels[peer.id] ?? 0) >= MEET_MINI_PLAYER_SPEECH_ON,
            micOn: meetCallPeerMicOn(peer),
          }))}
          onPin={setPinnedId}
        />
      </li>,
    );
  }
  // Audio-only people have no tile to play their sound, so it plays here.
  const audioOnlySinks = audioOnlyRemotes.flatMap((peer) =>
    remoteParticipantHasAudio(peer.stream) ? (
      <MeetRemoteAudio key={peer.id} stream={peer.stream} />
    ) : (
      []
    ),
  );
  const title = channelTitle ? meetLabels.meetInChannel(channelTitle) : meetLabels.productName;

  return (
    <div
      ref={stageRef}
      className={cn("meet-call-stage meet-call-stage--expanded meet-call-expanded", className)}
    >
      <div className="meet-call-stage__chrome">
        <header className="meet-call-stage__header">
          <div className="meet-call-stage__header-start">
            {onToggleSidebar ? (
              <div className="meet-call-stage__sidebar-toggle">
                <WorkspaceSidebarToggle open={sidebarOpen} onToggle={onToggleSidebar} />
              </div>
            ) : null}
            <div className="meet-call-stage__brand">
              <div className="meet-call-stage__copy">
                <h2 className="meet-call-stage__title">{title}</h2>
                <p className="meet-call-stage__meta">
                  <MeetCallStageMeta
                    count={room.participantCount}
                    startedAt={room.controller.startedAt}
                  />
                </p>
              </div>
            </div>
          </div>
          <div className="meet-call-stage__header-actions">
            <MeetCallChatToggle open={chatOpen} onToggle={toggleChat} />
          </div>
        </header>

        {knockers.length > 0 ? (
          <MeetCallKnockQueue
            knockers={knockers}
            onAdmit={(peerId) => room.controller.admitKnocker(peerId)}
            onDeny={(peerId) => room.controller.denyKnocker(peerId)}
            onAdmitError={room.onToastError}
          />
        ) : null}

        {waitingForAdmission ? (
          <div className="meet-call-stage__body meet-call-stage__body--waiting">
            <MeetCallKnockWaiting
              variant="stage"
              channelTitle={channelTitle}
              onCancel={cancelKnock}
            />
          </div>
        ) : (
          <div
            ref={setBody}
            className="meet-call-stage__body"
            data-device={deviceClass}
            data-tile-budget={budget}
            data-tiles-per-page={perPage}
          >
            {audioOnlySinks}
            {showFilmstrip ? (
              <div
                className="meet-call-stage__share"
                data-featured={sharing || presenter ? "share" : "pin"}
              >
                <div className="meet-call-stage__share-main">
                  {sharing ? (
                    room.controller.screenPreviewStream ? (
                      <MeetStreamVideo
                        stream={room.controller.screenPreviewStream}
                        muted
                        className="meet-call-stage__screen"
                      />
                    ) : (
                      <div className="meet-call-stage__screen-fallback">
                        {meetLabels.sharingScreen}
                      </div>
                    )
                  ) : featuredPeer ? (
                    renderPeerTile(featuredPeer, true)
                  ) : null}
                </div>
                <ul className="meet-call-stage__share-peers">{peerTiles}</ul>
              </div>
            ) : (
              <MeetCallPagedGrid
                pages={grid.pages}
                current={grid.current}
                onCurrentChange={grid.setCurrent}
                self={renderPeerTile(self)}
                renderTile={(id, offPage) => {
                  const peer = remotes.find((remote) => remote.id === id);
                  return peer ? renderPeerTile(peer, false, offPage) : null;
                }}
              />
            )}
          </div>
        )}

        {waitingForAdmission ? null : (
          <div className="meet-call-stage__dock">
            <MeetCallToolbar
              micOn={room.controller.micOn}
              videoOn={room.controller.videoOn}
              screenOn={room.controller.screenOn}
              callExitLabel={meetLabels.leave}
              callExitTitle={room.callExitTitle}
              callExitDescription={room.callExitDescription}
              cameras={room.cameras}
              microphones={room.microphones}
              speakers={room.speakers}
              activeCamera={room.activeCamera}
              activeMic={room.activeMic}
              activeSpeaker={room.activeSpeaker}
              onToggleMic={room.controller.toggleMic}
              onToggleVideo={room.controller.toggleVideo}
              videoLocked={room.controller.cameraSendingDisabled}
              onToggleScreenShare={() => void room.controller.toggleScreenShare()}
              onStartScreenShare={() => void room.controller.startScreenShare()}
              onStopScreenShare={() => void room.controller.stopScreenShare()}
              canShareScreen={room.controller.canShareScreen}
              onCameraChange={(id) => {
                const deviceId = meetDeviceIdForOption(room.cameras, id);
                if (!deviceId) return;
                void room.controller.switchCamera(deviceId);
              }}
              onMicrophoneChange={(id) => {
                const deviceId = meetDeviceIdForOption(room.microphones, id);
                if (!deviceId) return;
                void room.controller.switchMic(deviceId);
              }}
              onSpeakerChange={room.onSpeakerChange}
              lowData={room.controller.lowData}
              onLowDataChange={room.controller.setLowData}
              // Members leave without ceremony (rejoining is one click); guests
              // and end-call-for-all keep the confirmation dialog.
              confirmExit={!room.hasSignedInIdentity || room.callExitLabel === meetLabels.endCall}
              onConfirmExit={() => {
                onLeave?.();
                void (room.callExitLabel === meetLabels.endCall
                  ? room.controller.endCallForAll()
                  : room.controller.leave());
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** Head count and running time; ticks on its own so the stage does not re-render every second. */
function MeetCallStageMeta({ count, startedAt }: { count: number; startedAt: number | null }) {
  return <>{meetCallBarMeta(count, useMeetElapsedLabel(startedAt))}</>;
}
