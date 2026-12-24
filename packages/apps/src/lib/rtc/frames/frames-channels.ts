import { meetFramesCapFrame, type MeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import { MEET_UNRELIABLE_DATA_CHANNEL_ID } from "@/lib/rtc/session/meet-data-channel";

/**
 * The three frame channels of one link (#2631, spec "Links and channels").
 * They are negotiated on the link's existing peer connection, next to `meet`
 * (id 1): the SCTP association already exists, so no new offer is needed.
 *
 * Where frames are off (the join result's `videoFrames` is false) a link sends
 * no `frames-cap`, acts on none, and opens nothing: id 2 stays unopened as
 * before. Where they are on, the channels open only after both sides sent
 * `frames-cap` with `ok: true`, so an old client never gets data on a stream
 * it did not create.
 */

export const FRAMES_CHANNELS = {
  /** Pieces of non-key frames. Id 2 was reserved for this in `meet-data-channel.ts`. */
  delta: {
    label: "vdelta",
    init: {
      negotiated: true,
      id: MEET_UNRELIABLE_DATA_CHANNEL_ID,
      ordered: false,
      maxRetransmits: 0,
    },
  },
  /** Pieces of keyframes. */
  key: { label: "vkey", init: { negotiated: true, id: 3, ordered: true } },
  /** JSON control, 256 bytes per message. */
  control: { label: "vctl", init: { negotiated: true, id: 4, ordered: true } },
} as const satisfies Record<string, { label: string; init: RTCDataChannelInit }>;

export type FramesChannels = {
  delta: RTCDataChannel;
  key: RTCDataChannel;
  control: RTCDataChannel;
};

export type FramesLinkSetupOptions = {
  /** The join result's `videoFrames`. False: this link does nothing at all. */
  enabled: boolean;
  pc: Pick<RTCPeerConnection, "createDataChannel">;
  /** Send a text frame on this link's `meet` channel. */
  sendMeet: (text: string) => void;
  onOpen: (channels: FramesChannels) => void;
  onClose?: () => void;
};

/** One link's `frames-cap` exchange and its three channels. */
export class FramesLinkSetup {
  private readonly options: FramesLinkSetupOptions;
  private localOk = false;
  private remote: MeetFramesCap | null = null;
  private open: FramesChannels | null = null;

  constructor(options: FramesLinkSetupOptions) {
    this.options = options;
  }

  get channels(): FramesChannels | null {
    return this.open;
  }

  /** What the other side decodes, once it sent `frames-cap {ok: true}`. */
  get remoteCap(): MeetFramesCap | null {
    return this.enabledRemote();
  }

  /**
   * Send this side's `frames-cap`, on `meet` channel open and on change.
   * Nothing is sent where frames are off.
   */
  announce(cap: MeetFramesCap): void {
    if (!this.options.enabled) return;
    this.localOk = cap.ok;
    this.options.sendMeet(JSON.stringify(meetFramesCapFrame(cap)));
    this.reconcile();
  }

  /** A parsed `frames-cap` from the other side. Ignored where frames are off. */
  handleCap(cap: MeetFramesCap): void {
    if (!this.options.enabled) return;
    this.remote = cap;
    this.reconcile();
  }

  /** The peer connection goes away or is replaced: a new one starts over. */
  close(): void {
    this.localOk = false;
    this.remote = null;
    this.reconcile();
  }

  private enabledRemote(): MeetFramesCap | null {
    return this.remote?.ok ? this.remote : null;
  }

  private reconcile(): void {
    const want = this.options.enabled && this.localOk && this.enabledRemote() !== null;
    if (want && !this.open) this.create();
    else if (!want && this.open) this.teardown();
  }

  private create(): void {
    const made: RTCDataChannel[] = [];
    const make = (spec: (typeof FRAMES_CHANNELS)[keyof typeof FRAMES_CHANNELS]) => {
      const channel = this.options.pc.createDataChannel(spec.label, { ...spec.init });
      channel.binaryType = "arraybuffer";
      made.push(channel);
      return channel;
    };
    try {
      this.open = {
        delta: make(FRAMES_CHANNELS.delta),
        key: make(FRAMES_CHANNELS.key),
        control: make(FRAMES_CHANNELS.control),
      };
    } catch {
      // An id still in use after a close: stay on direct video for this link.
      for (const channel of made) channel.close();
      return;
    }
    this.options.onOpen(this.open);
  }

  private teardown(): void {
    const channels = this.open;
    this.open = null;
    if (!channels) return;
    for (const channel of [channels.delta, channels.key, channels.control]) {
      try {
        channel.close();
      } catch {
        // Transferred to the codec worker (#2807): the worker closes it.
      }
    }
    this.options.onClose?.();
  }
}
