import { MeetMeshSendBudget } from "@/meet-core/src/meet-mesh-send-budget";
import { MeetViewLog, meetSendReason, meetViewSummary } from "@/meet-core/src/meet-view-log";
import { meetStatsBeaconTarget } from "@/meet-core/src/meet-stats-link";
import { signalLane } from "@/lib/traffic/signaling-lane-client";
import { createMediaBinding } from "@/lib/rtc/session/bindings";
import { createRtcSession } from "@/lib/rtc/session/create-rtc-session";
import {
  meetDcPokeFrame,
  parseMeetDcView,
  type MeetDcView,
} from "@/lib/rtc/session/meet-data-channel";
import {
  isMeetFramesCapType,
  meetRelayFrameType,
  parseMeetFramesCap,
  parseMeetRelayFrame,
  type MeetFramesCap,
  type MeetRelayFrame,
} from "@/lib/rtc/session/meet-relay-frames";
import { createMeshMeetRoomChat, type MeetRoomChatMessage } from "@/lib/rtc/session/meet-room-chat";
import type { RtcPeerMesh } from "@/lib/rtc/session/peer-mesh";
import type { HttpSignalingFetch, HttpSignalingPollResult } from "@/lib/rtc/signaling/http-client";
import type { RtcPeerDescriptor, RtcSettings } from "@/lib/rtc/types";
import { meetMediaStateFrame, type MeetMediaState } from "@/meet-core/src/meet-data-chat";
import { announceMeetJoin } from "@/meet-core/src/meet-join-hint";
import { reopenMeetCamera } from "@/meet-core/src/meet-camera-reopen";
import { meetCameraFramesEncoded, watchMeetCamera } from "@/meet-core/src/meet-camera-watch";
import { buildMeetVideoConstraints } from "@/meet-core/src/meet-media-constraints";
import { formatMeetInboundDescription } from "@/meet-core/src/meet-opus-fmtp";
import {
  applyMeetSendEncodings,
  cameraSendingDisabled,
  DEFAULT_ENCODING_PREFS,
  meetViewHintStale,
  type MeetEncodingPrefs,
  type MeetSendLink,
  type MeetViewHints,
} from "@/meet-core/src/meet-send-encoding";
import { VIEW_HINT_TUNING, hintPeerCount } from "@/meet-core/src/meet-video-hints";
import { createBrowserFramesCodecs } from "@/meet-core/src/meet-frames-codecs";
import { audioReceiverOf, browserAudioExtraMs } from "@/meet-core/src/meet-frames-lip-sync";
import {
  MeetFramesCarrier,
  type MeetFramesShareSource,
} from "@/meet-core/src/meet-relay-frames-carrier";
import { MeetRelayTree } from "@/meet-core/src/meet-relay-tree";
import {
  browserMayRelay,
  browserRelayStats,
  browserWeakDevice,
  MEET_RELAY_DEV_BUDGET_BPS,
  meetRelayDevBudgetBps,
  meetRelayDevKickIn,
  meetRelayDevOverride,
} from "@/meet-core/src/meet-relay-stats";
import {
  meetViewRegistry,
  type MeetViewRegistry,
  type MeetViewTransport,
} from "@/meet-core/src/meet-view-registry";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";
import {
  effectiveSendProfile,
  effectiveShareProfile,
  screenCaptureHeight,
  videoLimitsFromJoin,
  DEFAULT_VIDEO_LIMITS,
  type VideoLimits,
} from "@/meet-core/src/meet-video-sender";
import type { RelayRequestOutcome } from "@/lib/rtc/session/relay-request";

/** How often a published share is checked for a capture size change. */
const SCREEN_WATCH_MS = 1000;

/** Where relay frames go (#2562). The sender is the connection the frame arrived on. */
export type MeetRelayFrameSink = {
  handleFrame: (remoteId: string, frame: MeetRelayFrame, pc: RTCPeerConnection) => void;
  /** `frames-cap` (#2634); only a tree with a frames carrier acts on it. */
  handleFramesCap?: (remoteId: string, cap: MeetFramesCap, pc: RTCPeerConnection) => void;
};

export type MeetRtcSessionOptions = {
  rtcSettings: RtcSettings;
  apiBase?: string;
  fetchImpl?: HttpSignalingFetch;
  getLocalStream: () => MediaStream | null;
  onLinkChange?: () => void;
  onPollData?: (data: HttpSignalingPollResult) => void | Promise<void>;
  shouldConnectToPeer?: (peer: RtcPeerDescriptor) => boolean;
  shouldHandleRtcSignals?: () => boolean;
  /** Offer gate: a knocker or an id outside the roster is never answered. */
  shouldAcceptOffer?: (from: string) => boolean;
  onPeerRemoved?: (remoteId: string, name: string, reason: "bye" | "roster") => void;
  onConnectionFailed?: (remoteId: string, name: string) => void;
  onPollError?: (error: unknown) => void;
  onPeerConnected?: (remoteId: string) => void;
  onRelayOutcome?: (remoteId: string, name: string, outcome: RelayRequestOutcome) => void;
  /** Join delivered `rtc.limits`. `audio` has already disabled camera sending. */
  onVideoLimits?: (limits: VideoLimits) => void;
  /** The user's camera toggle, so a profile change never switches it on. */
  cameraWanted?: () => boolean;
  /** Text from the negotiated Meet data channel. The sender is the remote peer id. */
  onMeetData?: (remoteId: string, data: string) => void;
  /**
   * This tab's media state, sent to each peer whose call data channel opens
   * (#2542). Null sends nothing (not in the call yet).
   */
  mediaState?: () => MeetMediaState | null;
  /** Guest path: read room ICE settings once the join returns a session key. */
  refreshRtcSettings?: (input: { sessionKey: string }) => Promise<RtcSettings | null>;
  onRtcSettings?: (settings: RtcSettings) => void;
  /** Where this page's tiles report what they show (#2463). Tests inject their own. */
  viewRegistry?: MeetViewRegistry;
  /** Relay tree frames (#2562). Without one, relay frames are dropped. Tests inject their own. */
  relayTree?: MeetRelayFrameSink;
};

/**
 * After a track swap inside a remote stream (relay tree child), re-assign the
 * stream to every video element that shows it: script track changes fire no
 * event the element reacts to.
 */
function rebindVideoElements(stream: MediaStream): void {
  if (typeof document === "undefined") return;
  for (const element of Array.from(document.querySelectorAll("video"))) {
    if (element.srcObject !== stream) continue;
    element.srcObject = stream;
    void element.play().catch(() => {});
  }
}

export class MeetRtcSession {
  private mesh: RtcPeerMesh | null = null;

  private limits: VideoLimits | null = null;

  private encoding: MeetEncodingPrefs = { ...DEFAULT_ENCODING_PREFS };

  private encodingRunning = false;

  private encodingDirty = false;

  /** Relay tree (#2562): only while the admin switch or the development override is on. */
  private tree: MeetRelayTree | null = null;
  /** The plain mesh's send budget, while there is no relay tree. */
  private meshBudget: MeetMeshSendBudget | null = null;

  private screenWatch: { timer: ReturnType<typeof setInterval>; trackId: string } | null = null;

  /** Last valid view hint per remote, with the connection it arrived on. */
  private readonly viewHints: MeetViewHints = new Map();

  /** Per remote: when a hint last triggered an apply, and a trailing apply. */
  private readonly hintApplyAt = new Map<string, number>();

  private readonly hintTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** The relay tree's frames carrier, while the call has one (#2634). */
  private framesCarrier: MeetFramesCarrier | null = null;
  /** A stalled camera is being opened again (#2959). */
  private reopeningCamera = false;
  /** Stops the RTP-side camera watch (#2959), while in a call. */
  private stopCameraWatch: (() => void) | null = null;
  /** The view hint this tab last sent each remote; a new carrier starts from them. */
  private readonly sentViews = new Map<string, MeetDcView>();

  /**
   * View heartbeat, while in a call: this tab repeats its views to every open
   * link, and as a sender re-applies a link whose "not shown" went stale.
   */
  private stopViewHeartbeat: (() => void) | null = null;

  /** Real-device stats beacon (tuning builds, turned on per browser), while in a call. */
  private stopStatsBeacon: (() => void) | null = null;
  private statsBeaconGeneration = 0;

  /** View frames sent and heard, and video on or off per link with the cause. */
  private readonly viewLog = new MeetViewLog();
  /** Per link, the last logged send state ("on" or "off"). */
  private readonly sendStates = new Map<string, string>();

  private readonly viewTransport: MeetViewTransport = {
    send: (remoteId, frame) => {
      const channel = this.mesh?.getDataChannel(remoteId);
      // Dropped while the channel is not open: the registry sends it again on open.
      if (!channel || channel.readyState !== "open") {
        this.viewLog.add(remoteId, "sent", "dropped: channel not open");
        return false;
      }
      this.mesh?.sendJsonTo(remoteId, frame);
      // The same view picks the camera rung this tab asks a relay for (#2638).
      const view = parseMeetDcView(JSON.stringify(frame));
      this.viewLog.add(remoteId, "sent", meetViewSummary(view));
      if (!view) return;
      this.sentViews.set(remoteId, view);
      this.framesCarrier?.setView(remoteId, view);
      return true;
    },
    // The receiver keeps its own total within today's (#2464).
    call: () => ({
      remotePeers: this.remotePeerCount(),
      maxVideoProfile: (this.limits ?? DEFAULT_VIDEO_LIMITS).maxVideoProfile,
    }),
  };

  constructor(private readonly options: MeetRtcSessionOptions) {}

  private get viewRegistry(): MeetViewRegistry {
    return this.options.viewRegistry ?? meetViewRegistry;
  }

  private createMesh(room: string): RtcPeerMesh {
    const binding = createMediaBinding({
      getLocalStream: this.options.getLocalStream,
      onRemoteStream: () => this.options.onLinkChange?.(),
    });

    return createRtcSession({
      channel: "meet",
      room,
      rtcSettings: this.options.rtcSettings,
      refreshRtcSettings: this.options.refreshRtcSettings,
      onRtcSettings: this.options.onRtcSettings,
      binding,
      formatInboundDescription: formatMeetInboundDescription,
      signaling: {
        apiBase: this.options.apiBase,
        fetchImpl: this.options.fetchImpl,
      },
      shouldConnectToPeer: this.options.shouldConnectToPeer,
      shouldHandleRtcSignals: this.options.shouldHandleRtcSignals,
      shouldAcceptOffer: this.options.shouldAcceptOffer,
      // Signaling over the Team presence links, behind the same lobby gate as an HTTP offer.
      peerLinks: { admit: (from) => this.admitsSignalsFrom(from) },
      onPollData: this.options.onPollData,
      onPeerRemoved: (remoteId, name, reason) => {
        this.forgetViewHint(remoteId);
        this.viewRegistry.peerLeft(remoteId);
        this.sentViews.delete(remoteId);
        this.tree?.peerLeft(remoteId);
        this.options.onPeerRemoved?.(remoteId, name, reason);
      },
      onConnectionFailed: this.options.onConnectionFailed,
      onPollError: this.options.onPollError,
      onPeerConnected: (remoteId) => {
        this.scheduleEncodingRefresh();
        this.viewRegistry.callChanged();
        this.options.onPeerConnected?.(remoteId);
      },
      onRelayOutcome: this.options.onRelayOutcome,
      onMeetData: (remoteId, data, pc) => this.handleMeetData(remoteId, data, pc),
      onMeetDataOpen: (remoteId) => {
        this.viewRegistry.channelOpened(remoteId);
        this.sendMediaStateTo(remoteId);
        this.tree?.channelOpened(remoteId);
      },
      onLinkChange: () => {
        if (this.iceSettled()) this.scheduleEncodingRefresh();
        this.tree?.replanSoon();
        this.options.onLinkChange?.();
      },
    });
  }

  /** The lobby gate: this tab is admitted and `from` is a roster peer that is not knocking. */
  private admitsSignalsFrom(from: string): boolean {
    if (this.options.shouldHandleRtcSignals?.() === false) return false;
    return this.options.shouldAcceptOffer?.(from) ?? true;
  }

  /** Our media state to one peer, on its call data channel. No HTTP post per peer. */
  private sendMediaStateTo(remoteId: string): void {
    const state = this.options.mediaState?.();
    if (!state) return;
    this.mesh?.sendJsonTo(remoteId, meetMediaStateFrame(state));
  }

  /** True when a selected pair can be read. Re-checked after every ICE restart. */
  private iceSettled(): boolean {
    return this.peerConnections().some((pc) => {
      const ice = pc.iceConnectionState;
      return ice === "connected" || ice === "completed";
    });
  }

  private peerConnections(): RTCPeerConnection[] {
    return this.sendLinks().map((link) => link.pc);
  }

  private sendLinks(): MeetSendLink[] {
    const mesh = this.mesh;
    if (!mesh) return [];
    return mesh.getPeerIds().flatMap((remoteId) => {
      const pc = mesh.getPeerConnection(remoteId);
      return pc ? [{ remoteId, pc }] : [];
    });
  }

  /**
   * View and relay frames are handled here, never routed to chat. Everything
   * else goes to the caller's router (chat and poke).
   */
  private handleMeetData(remoteId: string, data: string, pc: RTCPeerConnection): void {
    if (isMeetFramesCapType(data)) {
      // Never chat, valid or not. Only a tree with a frames carrier acts on it (#2634).
      const cap = parseMeetFramesCap(data);
      if (cap) (this.options.relayTree ?? this.tree)?.handleFramesCap?.(remoteId, cap, pc);
      return;
    }
    if (meetRelayFrameType(data)) {
      // A relay-typed frame never reaches chat, valid or not.
      const relay = parseMeetRelayFrame(data, { selfId: this.getMyId() ?? undefined });
      if (relay) (this.options.relayTree ?? this.tree)?.handleFrame(remoteId, relay, pc);
      return;
    }
    const view = parseMeetDcView(data);
    if (!view) {
      this.options.onMeetData?.(remoteId, data);
      return;
    }
    this.acceptViewHint(remoteId, pc, view);
  }

  /**
   * Keep the hint with the connection it arrived on and re-apply, at most
   * four times a second per remote; a burst ends in one trailing apply with
   * the last frame.
   */
  private acceptViewHint(remoteId: string, pc: RTCPeerConnection, view: MeetDcView): void {
    const now = Date.now();
    const before = this.viewHints.get(remoteId);
    this.viewHints.set(remoteId, { pc, view, at: now });
    this.viewLog.add(remoteId, "heard", meetViewSummary(view), now);
    // A heartbeat repeating what is applied only refreshes the hint's age.
    if (
      before &&
      before.pc === pc &&
      !meetViewHintStale(before, now) &&
      JSON.stringify(before.view) === JSON.stringify(view)
    ) {
      return;
    }
    this.tree?.replanSoon();
    if (this.hintTimers.has(remoteId)) return;
    const last = this.hintApplyAt.get(remoteId) ?? Number.NEGATIVE_INFINITY;
    const wait = last + VIEW_HINT_TUNING.minIntervalMs - Date.now();
    if (wait <= 0) {
      this.hintApplyAt.set(remoteId, Date.now());
      this.scheduleEncodingRefresh();
      return;
    }
    const timer = setTimeout(() => {
      this.hintTimers.delete(remoteId);
      this.hintApplyAt.set(remoteId, Date.now());
      this.scheduleEncodingRefresh();
    }, wait);
    this.hintTimers.set(remoteId, timer);
  }

  private forgetViewHint(remoteId: string): void {
    this.viewHints.delete(remoteId);
    this.hintApplyAt.delete(remoteId);
    const timer = this.hintTimers.get(remoteId);
    if (timer !== undefined) clearTimeout(timer);
    this.hintTimers.delete(remoteId);
  }

  private remotePeerCount(): number {
    const mesh = this.mesh;
    if (!mesh) return 0;
    const selfId = mesh.getMyId();
    return mesh.getPeerIds().filter((id) => id !== selfId).length;
  }

  private disableLocalCameraIfRequired(): void {
    if (!cameraSendingDisabled(this.limits)) return;
    const screenId = this.encoding.screenTrackId;
    for (const track of this.options.getLocalStream()?.getVideoTracks() ?? []) {
      if (screenId && track.id === screenId) continue;
      track.enabled = false;
    }
  }

  /**
   * Coalesce overlapping stats reads. `setParameters` does not renegotiate,
   * so a low-data or relay change never creates an offer.
   */
  scheduleEncodingRefresh(): void {
    this.encodingDirty = true;
    if (this.encodingRunning) return;
    this.encodingRunning = true;
    void this.drainEncodingRefresh();
  }

  /** One console line and log entry per link whose video goes on or off, with the cause. */
  private logSendStates(links: readonly MeetSendLink[]): void {
    const cameraOn = (this.options.cameraWanted?.() ?? false) && !this.isCameraSendingDisabled();
    const tree = this.tree?.sendTree() ?? null;
    for (const { remoteId, pc } of links) {
      const { on, why } = meetSendReason({ remoteId, pc, cameraOn, hints: this.viewHints, tree });
      const state = on ? "on" : "off";
      if (this.sendStates.get(remoteId) !== state) {
        this.sendStates.set(remoteId, state);
        // Camera off is every link at once: the log is enough.
        if (cameraOn)
          console.info(`[meet] send video to ${remoteId}: ${on ? "on" : "OFF"} (${why})`);
      }
      this.viewLog.add(remoteId, "send", `${state}: ${why.replace(/, heard [0-9.]+s ago/, "")}`);
    }
  }

  private async drainEncodingRefresh(): Promise<void> {
    try {
      while (this.encodingDirty) {
        this.encodingDirty = false;
        const links = this.sendLinks();
        if (links.length === 0) continue;
        this.logSendStates(links);
        try {
          await applyMeetSendEncodings(
            links,
            this.remotePeerCount(),
            this.limits ?? DEFAULT_VIDEO_LIMITS,
            this.encoding,
            this.options.cameraWanted?.() ?? false,
            this.viewHints,
            this.tree?.sendTree() ?? this.meshBudget?.sendTree() ?? null,
          );
        } catch {
          // A sender that is not ready yet is applied again on the next connect.
        }
      }
    } finally {
      this.encodingRunning = false;
      if (this.encodingDirty) this.scheduleEncodingRefresh();
    }
  }

  setEncodingPrefs(partial: Partial<MeetEncodingPrefs>): void {
    this.encoding = { ...this.encoding, ...partial };
    this.disableLocalCameraIfRequired();
    this.syncScreenWatch();
    this.scheduleEncodingRefresh();
    this.tree?.replanSoon();
  }

  /**
   * The published share, as the senders hold it. It is not in the camera
   * stream `getLocalStream` returns, and it reaches the senders only after
   * `publishScreen` set the id.
   */
  private screenTrack(): MediaStreamTrack | null {
    const id = this.encoding.screenTrackId;
    if (!id) return null;
    for (const pc of this.peerConnections()) {
      const track = pc.getSenders().find((sender) => sender.track?.id === id)?.track;
      if (track) return track;
    }
    return null;
  }

  /**
   * A text share has no size constraint, so the capture follows its window or
   * tab. The scale depends on that size: apply again when the track first
   * reaches a sender and whenever its size changes.
   */
  private syncScreenWatch(): void {
    const id = this.encoding.screenTrackId;
    if (this.screenWatch && this.screenWatch.trackId !== id) this.stopScreenWatch();
    if (!id || this.screenWatch) return;
    let applied: number | null = null;
    const timer = setInterval(() => {
      const track = this.screenTrack();
      if (!track) return;
      const height = screenCaptureHeight(track);
      if (height === applied) return;
      applied = height;
      this.scheduleEncodingRefresh();
    }, SCREEN_WATCH_MS);
    this.screenWatch = { timer, trackId: id };
  }

  private stopScreenWatch(): void {
    if (this.screenWatch) clearInterval(this.screenWatch.timer);
    this.screenWatch = null;
  }

  isCameraSendingDisabled(): boolean {
    return cameraSendingDisabled(this.limits);
  }

  getMesh(): RtcPeerMesh | null {
    return this.mesh;
  }

  getMyId(): string | null {
    return this.mesh?.getMyId() ?? null;
  }

  getSessionKey(): string | null {
    return this.mesh?.getSessionKey() ?? null;
  }

  getPeerConnection(remoteId: string): RTCPeerConnection | null {
    return this.mesh?.getPeerConnection(remoteId) ?? null;
  }

  getRemoteStream(remoteId: string): MediaStream | null {
    return this.mesh?.getRemoteStream(remoteId) ?? null;
  }

  getPeerIds(): string[] {
    return this.mesh?.getPeerIds() ?? [];
  }

  getLimits(): VideoLimits | null {
    return this.limits;
  }

  kickPoll(): void {
    this.mesh?.kickPoll();
  }

  /** Ask one peer to poll now. No command travels here — authority stays on HTTP. */
  sendPollPoke(remoteId: string): void {
    this.mesh?.sendJsonTo(remoteId, meetDcPokeFrame());
  }

  /** Same poke to every connected peer. */
  broadcastPollPoke(): void {
    this.mesh?.broadcastJson(meetDcPokeFrame());
  }

  /** Chat on every open Meet data channel. HTTP stays with the caller. */
  sendRoomChat(message: MeetRoomChatMessage): void {
    const mesh = this.mesh;
    if (!mesh) return;
    createMeshMeetRoomChat(mesh).sendRoomChat(message);
  }

  async join(input: { room: string; peerId: string; name: string }): Promise<{
    peerId: string;
    peers: RtcPeerDescriptor[];
    sessionKey?: string | null;
  }> {
    if (this.mesh) await this.leave();
    this.mesh = this.createMesh(input.room);
    this.viewRegistry.attach(this.viewTransport);
    // Call setup (#2419): the join and the dialling after it skip the background queue.
    signalLane("join");
    const joined = await this.mesh.join({ name: input.name, peerId: input.peerId });
    if (joined.superseded) return { peerId: "", peers: [] };
    this.limits = videoLimitsFromJoin(joined.limits);
    this.disableLocalCameraIfRequired();
    this.options.onVideoLimits?.(this.limits);
    if (this.limits.relayTree) this.startRelayTree();
    else this.startMeshBudget();
    this.scheduleEncodingRefresh();
    this.viewRegistry.callChanged();
    this.startStatsBeacon();
    this.startCameraWatch();
    this.startViewHeartbeat();
    // Every build: the stability runs read why a link paused.
    (globalThis as { __wgwMeetViewLog?: () => unknown }).__wgwMeetViewLog = () =>
      this.viewLog.snapshot();
    announceMeetJoin(input.room, joined.peers);
    return joined;
  }

  async updateJoinName(name: string): Promise<void> {
    await this.mesh?.updateJoinName(name);
  }

  retryRoomPeerConnections(): void {
    this.mesh?.retryRoomPeerConnections();
  }

  async replaceAudioTrack(track: MediaStreamTrack): Promise<void> {
    await this.mesh?.replaceAudioTrack(track);
  }

  async replaceVideoTrack(track: MediaStreamTrack): Promise<void> {
    await this.mesh?.replaceVideoTrack(track);
    this.scheduleEncodingRefresh();
    this.tree?.replanSoon();
  }

  /**
   * The frames carrier (#2634) where the join result says `videoFrames`. The
   * codec worker is probed in the background; until then, and in a browser
   * without WebCodecs, this tab announces nothing and stays on the RTP tree.
   */
  private createFramesCarrier(): MeetFramesCarrier | null {
    if (this.limits?.videoFrames !== true) return null;
    const carrier = new MeetFramesCarrier({
      now: () => Date.now(),
      myId: () => this.getMyId(),
      pc: (id) => this.getPeerConnection(id),
      sendMeet: (id, text) => this.mesh?.sendJsonTo(id, JSON.parse(text)),
      camera: () => this.cameraTrack(),
      share: () => this.frameShare(),
      cameraStalled: (track) => void this.reopenCamera(track),
      trustedRelay: (sender) => this.tree?.child.relayOf(sender) ?? null,
      linksChanged: () => this.tree?.replanSoon(),
      audioReceiver: (sender) => audioReceiverOf(this.getPeerConnection(sender)),
      audioExtraMs: () => browserAudioExtraMs(),
      lowData: () => this.encoding.lowData,
    });
    this.framesCarrier = carrier;
    for (const [remoteId, view] of this.sentViews) carrier.setView(remoteId, view);
    void createBrowserFramesCodecs().then(
      (codecs) => {
        if (codecs) carrier.setCodecs(codecs);
      },
      () => {},
    );
    return carrier;
  }

  /**
   * The live share as the frames encoder reads it (#2639): the published
   * share track, with today's share ceiling (every cap but the peer count).
   */
  private frameShare(): MeetFramesShareSource | null {
    const track = this.screenTrack();
    if (!track || track.readyState !== "live") return null;
    const lowData = this.encoding.lowData;
    const profile = effectiveShareProfile({
      limits: this.limits ?? DEFAULT_VIDEO_LIMITS,
      relayed: false,
      lowData,
    });
    return { track, ceilingHeight: VIDEO_PROFILE_SPECS[profile].height, lowData };
  }

  /**
   * The frames watchdog or the RTP camera watch found the camera stalled (#2959): open it
   * again, one at a time. The new track replaces it on every direct link,
   * and frames come back on it.
   */
  private async reopenCamera(stalled: MediaStreamTrack): Promise<void> {
    if (this.reopeningCamera) return;
    this.reopeningCamera = true;
    try {
      const result = await reopenMeetCamera(stalled, {
        stream: () => (this.mesh ? this.options.getLocalStream() : null),
        wanted: () => (this.options.cameraWanted?.() ?? false) && !this.isCameraSendingDisabled(),
        sharing: () => Boolean(this.encoding.screenTrackId),
        open: (deviceId) =>
          navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildMeetVideoConstraints(deviceId),
          }),
        replaceVideoTrack: (track) => this.replaceVideoTrack(track),
      });
      console.warn(`[meet] camera reopen after a stall: ${result}`);
      // The self-view shows the same stream; Safari does not follow a script track swap.
      const stream = this.options.getLocalStream();
      if (result === "reopened" && stream) rebindVideoElements(stream);
    } finally {
      this.reopeningCamera = false;
    }
  }

  /**
   * Every `VIEW_HINT_TUNING.settleTickMs` the view registry ticks: each open
   * link hears its current view once per `refreshMs`, every tick while the
   * call settles (a lost frame or a missed visibility event heals). The
   * sender side re-applies
   * encodings once a heard "not shown" goes stale, so that link gets the
   * small rung instead of staying paused on a hint nobody repeats.
   */
  private startViewHeartbeat(): void {
    this.stopViewHeartbeat?.();
    const staleSeen = new Set<string>();
    const timer = setInterval(() => {
      this.viewRegistry.tick();
      const now = Date.now();
      let changed = false;
      for (const [remoteId, stored] of this.viewHints) {
        const stale = meetViewHintStale(stored, now);
        if (stale === staleSeen.has(remoteId)) continue;
        if (stale) staleSeen.add(remoteId);
        else staleSeen.delete(remoteId);
        changed ||= stale;
      }
      for (const remoteId of staleSeen)
        if (!this.viewHints.has(remoteId)) staleSeen.delete(remoteId);
      if (changed) this.scheduleEncodingRefresh();
    }, VIEW_HINT_TUNING.settleTickMs);
    this.stopViewHeartbeat = () => clearInterval(timer);
  }

  /** A camera whose RTP encoders code nothing while it looks fine is opened again (#2959). */
  private startCameraWatch(): void {
    this.stopCameraWatch?.();
    this.stopCameraWatch = watchMeetCamera({
      camera: () => this.cameraTrack(),
      wanted: () => (this.options.cameraWanted?.() ?? false) && !this.isCameraSendingDisabled(),
      framesEncoded: (track) => meetCameraFramesEncoded(this.peerConnections(), track),
      stalled: (track) => {
        console.warn("[meet] camera stalled: its video encoders code no frames");
        void this.reopenCamera(track);
      },
      now: () => Date.now(),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    });
  }

  /** The camera as the encoder reads it: the local video track that is not the share. */
  private cameraTrack(): MediaStreamTrack | null {
    const screenId = this.encoding.screenTrackId;
    const track = this.options
      .getLocalStream()
      ?.getVideoTracks()
      .find((candidate) => candidate.id !== screenId && candidate.readyState === "live");
    return track ?? null;
  }

  /** Without the relay tree, the plain mesh's send budget holds this tab's total upload. */
  private startMeshBudget(): void {
    this.meshBudget?.stop();
    const devBudget = meetRelayDevBudgetBps();
    this.meshBudget = new MeetMeshSendBudget({
      clock: {
        now: () => Date.now(),
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
      },
      stats: browserRelayStats,
      links: () => this.sendLinks().map((link) => ({ id: link.remoteId, pc: link.pc })),
      hints: () => this.viewHints,
      ceiling: (view) =>
        effectiveSendProfile({
          limits: this.limits ?? DEFAULT_VIDEO_LIMITS,
          relayed: false,
          lowData: this.encoding.lowData,
          remotePeers: hintPeerCount(view, this.remotePeerCount()),
        }),
      cameraOn: () => (this.options.cameraWanted?.() ?? false) && !this.isCameraSendingDisabled(),
      sharing: () => Boolean(this.encoding.screenTrackId),
      micOn: () => this.micLive(),
      fixedBudgetBps: () => devBudget,
      refreshEncodings: () => this.scheduleEncodingRefresh(),
    });
    this.meshBudget.start();
    // Development builds expose it for the e2e.
    if (import.meta.env.DEV)
      (globalThis as { __wgwMeshBudget?: unknown }).__wgwMeshBudget = this.meshBudget;
  }

  private micLive(): boolean {
    return (
      this.options
        .getLocalStream()
        ?.getAudioTracks()
        .some((track) => track.enabled && track.readyState === "live") ?? false
    );
  }

  private startRelayTree(): void {
    this.tree?.stop();
    const override = meetRelayDevOverride();
    const devBudget = meetRelayDevBudgetBps();
    this.tree = new MeetRelayTree(
      {
        clock: {
          now: () => Date.now(),
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
        },
        stats: browserRelayStats,
        myId: () => this.getMyId(),
        peerIds: () => this.getPeerIds().filter((id) => id !== this.getMyId()),
        pc: (id) => this.getPeerConnection(id),
        remoteStream: (id) => this.getRemoteStream(id),
        send: (id, frame) => this.mesh?.sendJsonTo(id, frame),
        hints: () => this.viewHints,
        cameraOn: () => (this.options.cameraWanted?.() ?? false) && !this.isCameraSendingDisabled(),
        sharing: () => Boolean(this.encoding.screenTrackId),
        lowData: () => this.encoding.lowData,
        limits: () => this.limits ?? DEFAULT_VIDEO_LIMITS,
        refreshEncodings: () => this.scheduleEncodingRefresh(),
        addRelaySlot: (id) => this.mesh?.addRelaySlot(id) ?? Promise.resolve(null),
        offers: (id) => this.mesh?.isInitiator(id) ?? false,
        rebind: rebindVideoElements,
        mayRelay: browserMayRelay,
        weakDevice: browserWeakDevice,
        micOn: () => this.micLive(),
        fixedBudgetBps: () => devBudget ?? (override ? MEET_RELAY_DEV_BUDGET_BPS : null),
        kickInViewers: meetRelayDevKickIn,
      },
      this.createFramesCarrier(),
    );
    this.tree.start();
    // Development builds expose the running tree for the e2e.
    if (import.meta.env.DEV)
      (globalThis as { __wgwRelayTree?: unknown }).__wgwRelayTree = this.tree;
  }

  private startStatsBeacon(): void {
    this.stopStatsBeacon?.();
    this.stopStatsBeacon = null;
    // Static check, so a release build drops the beacon (and its import) from the bundle.
    if (!import.meta.env.DEV && import.meta.env.VITE_WGW_MEET_TUNING !== "1") return;
    const generation = ++this.statsBeaconGeneration;
    void import("@/meet-core/src/meet-stats-beacon").then(({ startMeetStatsBeacon }) => {
      if (generation !== this.statsBeaconGeneration) return;
      const target = meetStatsBeaconTarget();
      if (!target) return;
      this.stopStatsBeacon = startMeetStatsBeacon(
        {
          connections: () => this.sendLinks(),
          names: () =>
            new Map((this.mesh?.getRoomPeers() ?? []).map((peer) => [peer.id, peer.name])),
          myName: () => this.mesh?.getMyName() ?? "",
          frames: () => this.tree?.state().frames ?? null,
          plan: () => this.tree?.state().planInput ?? null,
          // Also an ended track: the beacon tells what the camera did (#2959).
          camera: () =>
            this.options
              .getLocalStream()
              ?.getVideoTracks()
              .find((track) => track.id !== this.encoding.screenTrackId) ?? null,
        },
        target,
      );
    });
  }

  async leave(opts?: { sendBye?: boolean }): Promise<void> {
    this.stopViewHeartbeat?.();
    this.stopViewHeartbeat = null;
    this.viewLog.clear();
    this.sendStates.clear();
    this.statsBeaconGeneration++;
    this.stopStatsBeacon?.();
    this.stopStatsBeacon = null;
    this.stopCameraWatch?.();
    this.stopCameraWatch = null;
    this.stopScreenWatch();
    this.meshBudget?.stop();
    if (import.meta.env.DEV && this.meshBudget) {
      (globalThis as { __wgwMeshBudget?: unknown }).__wgwMeshBudget = null;
    }
    this.meshBudget = null;
    this.tree?.stop();
    if (import.meta.env.DEV && this.tree) {
      (globalThis as { __wgwRelayTree?: unknown }).__wgwRelayTree = null;
    }
    this.tree = null;
    this.framesCarrier = null;
    this.sentViews.clear();
    if (!this.mesh) return;
    this.viewRegistry.detach(this.viewTransport);
    for (const remoteId of [...this.viewHints.keys(), ...this.hintTimers.keys()]) {
      this.forgetViewHint(remoteId);
    }
    if (opts?.sendBye !== false) {
      await this.mesh.sendByeToAll();
    }
    await this.mesh.leave();
    this.mesh = null;
  }
}
