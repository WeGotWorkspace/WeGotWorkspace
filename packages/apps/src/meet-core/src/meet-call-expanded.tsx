import { type CSSProperties, type ReactNode, useCallback, useRef, useState } from "react";
import { MessageSquare } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { meetCallBarMeta } from "@/meet-core/src/meet-call-bar";
import { MeetCallKnockQueue, MeetCallKnockWaiting } from "@/meet-core/src/meet-call-knock";
import { defaultMeetCallChatOpen } from "@/meet-core/src/meet-call-chat-panel";
import {
  meetCallPeerMicOn,
  meetCallPeerScreenSharing,
  meetCallPeerSharePaused,
  type MeetCallSpotlightPeer,
} from "@/meet-core/src/meet-call-spotlight";
import { MEET_MINI_PLAYER_SPEECH_ON } from "@/meet-core/src/meet-mini-player-subject";
import { useMeetSpeechLevels } from "@/meet-core/src/use-meet-speech-levels";
import { MeetCallScrollGrid } from "@/meet-core/src/meet-call-scroll-grid";
import { MeetCallPhoneGrid } from "@/meet-core/src/meet-call-phone-grid";
import { useMeetCallGrid } from "@/meet-core/src/use-meet-call-grid";
import type { MeetCallStageRoomProps } from "@/meet-core/src/meet-call-stage";
import { MeetCallToolbar } from "@/meet-core/src/meet-call-toolbar";
import { meetDeviceIdForOption } from "@/meet-core/src/meet-device-utils";
import { useMeetStageDeviceClass } from "@/meet-core/src/use-meet-stage-device-class";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { remoteVideoSuppressed } from "@/meet-core/src/meet-video-sender";
import { MeetPeerTile } from "@/meet-core/src/meet-peer-tile";
import { MeetStreamVideo } from "@/meet-core/src/meet-stream-video";
import { cn } from "@/lib/utils";
import { useMeetElapsedLabel } from "@/meet-core/src/use-meet-elapsed-label";
import { WorkspaceSidebarToggle } from "@/workspace-shell/src/workspace-app-layout";
import { NoticeBar } from "@/notice-bar/src/notice-bar";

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
    disclosedMedia: { camera: selfCameraOn(room), mic: room.controller.micOn },
  };
}

/** Our camera as the self tile shows it: a camera that stopped (#2959) shows the avatar. */
function selfCameraOn(room: MeetCallStageRoomProps): boolean {
  return room.controller.videoOn && !room.controller.cameraStopped;
}

/**
 * A paused share (#2938) says why on the presenter's own tile. Their small
 * filmstrip copy keeps "Presenting": the sentence does not fit there, and the
 * featured tile above says it.
 */
function tileCaption(
  peer: MeetCallSpotlightPeer,
  isSelf: boolean,
  filmstripCopy: boolean,
): string | undefined {
  if (!isSelf && !filmstripCopy && meetCallPeerSharePaused(peer)) {
    return meetLabels.sharePausedForViewers(peer.name);
  }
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
  const remoteIds = remotes.map((peer) => peer.id);
  const peers = [self, ...remotes];
  const pinnedPeer = pinnedId ? (peers.find((peer) => peer.id === pinnedId) ?? null) : null;
  // A remote screen share takes the featured area for every viewer, pinned or
  // not. The local share wins over a remote one; a pin takes the area once
  // no one shares.
  const presenter = sharing ? null : (remotes.find(meetCallPeerScreenSharing) ?? null);
  const featuredPeer = sharing ? null : (presenter ?? pinnedPeer);
  const showFilmstrip = sharing || featuredPeer != null;
  // A phone stage without a share or pin: two columns that scroll, one tile
  // per person, the self view small on top.
  const phoneGrid = deviceClass === "phone" && !showFilmstrip;
  // One scrolling grid, a tile for everyone (#2815); the speaker and the
  // pinned person stay on its first screen.
  const { budget, firstScreen, order, onActivity, columns, rows } = useMeetCallGrid({
    body,
    deviceClass,
    active: reportViews && !waitingForAdmission,
    remoteIds: showFilmstrip ? [] : remoteIds,
    pinnedId: pinnedPeer && pinnedPeer.id !== self.id ? pinnedPeer.id : null,
    levelsRef: speechSamplesRef,
    shownRef: shownTilesRef,
    phone: phoneGrid,
  });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const showSpeaking = useCallback((next: Readonly<Record<string, number>>) => {
    for (const tile of stageRef.current?.querySelectorAll<HTMLElement>("[data-speech-id]") ?? []) {
      const id = tile.dataset.speechId ?? "";
      tile.toggleAttribute("data-speaking", (next[id] ?? 0) >= MEET_MINI_PLAYER_SPEECH_ON);
    }
  }, []);
  // A speaking flip is written into the tiles' DOM, not into React state.
  useMeetSpeechLevels(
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
    // Tiles and the grid order only need "speaking or not".
    {
      threshold: MEET_MINI_PLAYER_SPEECH_ON,
      samplesRef: speechSamplesRef,
      onChange: showSpeaking,
      publish: false,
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
  // Beside a share or a pin, the filmstrip holds every remote person and
  // scrolls: nobody with the camera on is audio only. A tile scrolled out of
  // the strip reports "not shown", so that sender pauses video (#2464).
  const shownRemotes = showFilmstrip ? remotes : [];
  // A strip shows a few tiles at a time; the budget counts at most its own size.
  shownTilesRef.current = showFilmstrip
    ? Math.min(shownRemotes.length, budget) + (featuredPeer && featuredPeer.id !== self.id ? 1 : 0)
    : Math.min(order.length, firstScreen);
  const renderPeerTile = (peer: (typeof peers)[number], featured = false) => {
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
        spotlight={!showFilmstrip && peers.length === 1}
        speaking={(speechSamplesRef.current[peer.id] ?? 0) >= MEET_MINI_PLAYER_SPEECH_ON}
        pinned={peer.id === pinnedPeer?.id}
        onTogglePin={(next) => setPinnedId(next ? peer.id : null)}
        caption={room.controller.relayTiles[peer.id] ?? tileCaption(peer, isSelf, filmstripCopy)}
        remoteMedia={peer.remoteMedia}
        disclosedMedia={
          isSelf ? { camera: selfCameraOn(room), mic: room.controller.micOn } : peer.disclosedMedia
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
  const title = channelTitle ? meetLabels.meetInChannel(channelTitle) : meetLabels.productName;

  return (
    <div
      ref={stageRef}
      className={cn("meet-call-stage meet-call-stage--expanded meet-call-expanded", className)}
      data-layout={phoneGrid ? "phone" : undefined}
      // In a call the whole screen is dark, also in the light theme. Menus that
      // open from it follow (ui/portal-theme-vars).
      data-theme="dark"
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

        <NoticeBar
          label={meetLabels.noticeBarLabel}
          notices={[
            room.controller.cameraStopped
              ? {
                  id: "camera-stopped",
                  tone: "warning",
                  title: meetLabels.cameraStopped,
                  actionLabel: meetLabels.restartCamera,
                  onAction: () => void room.controller.restartCamera(),
                  actionDisabled: room.controller.restartingCamera,
                }
              : null,
          ]}
        />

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
            data-first-screen={firstScreen}
          >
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
            ) : phoneGrid ? (
              <MeetCallPhoneGrid
                shown={order}
                onActivity={onActivity}
                self={{
                  name: self.name,
                  stream: self.stream,
                  videoOn: selfCameraOn(room),
                  micOn: room.controller.micOn,
                }}
                renderTile={(id) => {
                  const peer = remotes.find((remote) => remote.id === id);
                  return peer ? renderPeerTile(peer) : null;
                }}
              />
            ) : (
              <MeetCallScrollGrid
                ids={order}
                lead={renderPeerTile(self)}
                className={cn(
                  "meet-call-stage__grid",
                  order.length + 1 > columns * rows && "meet-call-stage__grid--scrolls",
                )}
                itemClassName="meet-call-stage__grid-item"
                onActivity={onActivity}
                style={
                  {
                    "--meet-call-grid-columns": columns,
                    "--meet-call-grid-rows": rows,
                  } as CSSProperties
                }
                renderTile={(id) => {
                  const peer = remotes.find((remote) => remote.id === id);
                  return peer ? renderPeerTile(peer) : null;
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
