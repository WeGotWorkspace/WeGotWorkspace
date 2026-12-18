import { ForwardSignal, type ForwardOptions } from "@/lib/rtc/session/forward-signal";
import type { FwdFrame } from "@/lib/rtc/session/forward-frame";
import type { MeshFrameTap } from "@/lib/rtc/session/mesh-peer-dialer";
import type { MeshPeerRegistry } from "@/lib/rtc/session/mesh-peer-registry";
import {
  PeerLinkSignal,
  type PeerLinkSignalHost,
  type PeerLinksOptions,
  type PeerLinkTransport,
} from "@/lib/rtc/session/peer-link-signal";

/** What the mesh offers both routes: the link signal's surface, its peers and its certificate. */
export type MeshSignalRoutesHost = PeerLinkSignalHost & {
  peers: MeshPeerRegistry;
  myFingerprint: () => string | undefined;
};

/** The forward route's view of the mesh's own channels. */
export type MeshChannelPorts = {
  open: (id: string) => boolean;
  connecting: (id: string) => boolean;
  connected: (id: string) => boolean;
  sendFrame: (id: string, frame: FwdFrame) => boolean;
};

export type MeshSignalRoutesOptions = {
  peerLinks?: PeerLinksOptions & { links: PeerLinkTransport };
  forward?: ForwardOptions;
};

/**
 * The ways a mesh can send offer, answer and ICE without PHP, tried in order:
 * the Team presence link (#2541), then a sponsor this tab is connected to
 * (#2546). False from `trySend`: the mesh sends over HTTP.
 */
export class MeshSignalRoutes {
  constructor(
    private readonly link: PeerLinkSignal | null,
    private readonly forward: ForwardSignal | null,
  ) {}

  start(): void {
    this.link?.start();
  }

  stop(): void {
    this.link?.stop();
    this.forward?.stop();
  }

  async trySend(to: string, type: string, payload: unknown): Promise<boolean> {
    if (this.link?.trySend(to, type, payload) === true) return true;
    return (await this.forward?.route(to, type, payload)) === true;
  }

  noteHttpOffer(from: string): void {
    this.link?.noteHttpOffer(from);
    this.forward?.noteHttpOffer(from);
  }

  carries(id: string): boolean {
    return this.link?.carries(id) === true || this.forward?.carries(id) === true;
  }

  relayWaitMs(id: string): number | undefined {
    if (this.link?.carries(id)) return this.link.relayWaitMs(id);
    return this.forward?.relayWaitMs(id) ?? this.link?.relayWaitMs(id);
  }

  onRoster(): void {
    this.link?.onRoster();
    this.forward?.onRoster();
  }

  onPollCycle(): void {
    this.link?.onPollCycle();
    this.forward?.onPollCycle();
  }

  /** A text on a mesh channel. True: a `fwd` frame, which the app never sees. */
  onFrame(remoteId: string, raw: string): boolean {
    return this.forward?.onFrame(remoteId, raw) === true;
  }

  onChannelOpen(remoteId: string): void {
    this.forward?.onChannelOpen(remoteId);
  }
}

/** The dialer's frame tap, reading the routes lazily (they are built after the dialer). */
export function routesFrameTap(routes: () => MeshSignalRoutes | null): MeshFrameTap {
  return {
    frame: (id, raw) => routes()?.onFrame(id, raw) === true,
    open: (id) => routes()?.onChannelOpen(id),
  };
}

/** How the forward route reaches this mesh's own channels. */
export function meshChannelPorts(peers: MeshPeerRegistry): MeshChannelPorts {
  const open = (id: string) => peers.dataChannel(id)?.readyState === "open";
  return {
    open,
    connecting: (id) => peers.linkStateOf(id) === "connecting",
    connected: (id) => peers.linkStateOf(id) === "connected" && open(id),
    sendFrame: (id, frame) => {
      if (!open(id)) return false;
      peers.sendJsonTo(id, frame);
      return true;
    },
  };
}

/** Null when the mesh declared neither route. */
export function createMeshSignalRoutes(
  host: MeshSignalRoutesHost,
  options: MeshSignalRoutesOptions,
): MeshSignalRoutes | null {
  if (!options.peerLinks && !options.forward) return null;
  const link = options.peerLinks ? new PeerLinkSignal(host, options.peerLinks) : null;
  const forward = options.forward
    ? new ForwardSignal(
        {
          ...meshChannelPorts(host.peers),
          room: host.options.room,
          getMyId: host.getMyId,
          myFingerprint: host.myFingerprint,
          getRoomPeers: host.getRoomPeers,
          peerConnection: host.peerConnection,
          sendSignal: host.sendSignal,
          exchange: host.exchange,
          signalsEnabled: host.signalsEnabled,
          kickPoll: host.kickPoll,
          onForwardAnswer: host.onLinkAnswer,
          scheduleTimeout: host.scheduleTimeout,
          cancelTimeout: host.cancelTimeout,
          now: host.now,
          log: host.log,
        },
        options.forward,
      )
    : null;
  return new MeshSignalRoutes(link, forward);
}
