import { rtcLog } from "@/lib/rtc/log";
import {
  parseRtcSignalEnvelope,
  type RtcSignalEnvelope,
} from "@/lib/rtc/session/peer-link-signal-envelope";
import type {
  PrincipalLinkRegistry,
  PrincipalSignalClaim,
} from "@/lib/rtc/session/principal-link-registry";
import type { SignalingChannel } from "@/lib/rtc/types";

/**
 * Tab-channel messages that carry `rtc-signal` frames between a follower
 * window and the presence leader (#2544, spec `2540-peer-link-signaling`,
 * Multi-tab). Only the leader holds presence links.
 */
export type PrincipalSignalTabMessage =
  | {
      /** Follower → leader: every peer id this tab answers for (the full set). */
      type: "signal-claims";
      fromTab: string;
      claims: PrincipalSignalClaim[];
    }
  | {
      /** Follower → leader: send this frame on the leader's links to `username`. */
      type: "signal-out";
      fromTab: string;
      username: string;
      envelope: RtcSignalEnvelope;
    }
  | {
      /**
       * Leader → one follower: a frame for a peer id it claimed. `username` is
       * the presence roster's account of the link it arrived on, never a value
       * from the frame; `linkId` is that link's presence peer id.
       */
      type: "signal-in";
      fromTab: string;
      toTab: string;
      username: string;
      linkId: string;
      envelope: RtcSignalEnvelope;
    };

const CHANNELS = new Set<string>(["meet", "collab", "principal", "chat", "sheet", "slides"]);

/** At most this many claims per follower tab are kept by the leader. */
export const MAX_SIGNAL_CLAIMS_PER_TAB = 8;

function isClaim(value: unknown): value is PrincipalSignalClaim {
  if (!value || typeof value !== "object") return false;
  const claim = value as Record<string, unknown>;
  return (
    typeof claim.channel === "string" &&
    CHANNELS.has(claim.channel) &&
    typeof claim.room === "string" &&
    claim.room !== "" &&
    typeof claim.peerId === "string" &&
    claim.peerId !== ""
  );
}

/** Shape check only; the receiving side parses the envelope again. */
export function isPrincipalSignalTabMessage(value: unknown): value is PrincipalSignalTabMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as Record<string, unknown>;
  if (typeof msg.fromTab !== "string") return false;
  if (msg.type === "signal-claims") return Array.isArray(msg.claims);
  if (msg.type === "signal-out") {
    return typeof msg.username === "string" && !!msg.envelope && typeof msg.envelope === "object";
  }
  if (msg.type === "signal-in") {
    // `username` may be missing or empty here: the follower drops such a frame itself.
    return (
      typeof msg.toTab === "string" &&
      typeof msg.linkId === "string" &&
      !!msg.envelope &&
      typeof msg.envelope === "object"
    );
  }
  return false;
}

/** Re-validate a frame that crossed the tab channel (same checks as off the wire). */
function reparse(envelope: unknown): RtcSignalEnvelope | null {
  try {
    return parseRtcSignalEnvelope(JSON.stringify(envelope));
  } catch {
    return null;
  }
}

function claimKey(channel: SignalingChannel, room: string, peerId: string): string {
  return `${channel}\0${room}\0${peerId}`;
}

export type PrincipalSignalRelayDeps = {
  registry: Pick<
    PrincipalLinkRegistry,
    | "setSignalRelay"
    | "setSignalForward"
    | "signalPeerClaims"
    | "subscribeSignalClaims"
    | "sendToUsername"
    | "receiveSignal"
  >;
  tabId: string;
  post: (message: PrincipalSignalTabMessage) => void;
};

/**
 * Carries `rtc-signal` frames for a call in a follower window over the
 * `wgw.principal.tab` BroadcastChannel.
 *
 * Leader: keeps each follower's claimed peer ids; forwards an inbound frame
 * whose `to` a follower claimed, with the link's server presence username; and
 * sends a follower's frames on its own links. It runs no mesh checks: it has no
 * roster of that mesh.
 *
 * Follower: tells the leader its peer ids (again on every leader roster, so a
 * new leader learns them), sends through the leader while the leader reports
 * an open link to that user, and hands inbound frames to its own registry, so
 * the mesh runs receiver checks 1 to 5 against the relayed username. A frame
 * without a username is dropped. Without a leader answer, the mesh's answer
 * wait moves the pair to PHP.
 */
export class PrincipalSignalRelay {
  private role: "leader" | "follower" | null = null;

  /** Leader: claim key → follower tab id. */
  private readonly followerClaims = new Map<string, string>();

  /** Follower: usernames the leader holds an open presence link to. */
  private leaderLinks: ReadonlySet<string> = new Set();

  private readonly unsubscribeClaims: () => void;

  constructor(private readonly deps: PrincipalSignalRelayDeps) {
    this.unsubscribeClaims = deps.registry.subscribeSignalClaims(() => {
      if (this.role === "follower") this.postClaims();
    });
  }

  becomeLeader(): void {
    this.role = "leader";
    this.leaderLinks = new Set();
    this.deps.registry.setSignalRelay(null);
    this.deps.registry.setSignalForward((username, linkId, envelope) =>
      this.forward(username, linkId, envelope),
    );
  }

  becomeFollower(): void {
    this.role = "follower";
    this.followerClaims.clear();
    this.leaderLinks = new Set();
    this.deps.registry.setSignalForward(null);
    this.deps.registry.setSignalRelay({
      hasLink: (username) => this.leaderLinks.has(username),
      send: (username, envelope) => this.sendThroughLeader(username, envelope),
    });
    this.postClaims();
  }

  stop(): void {
    this.role = null;
    this.unsubscribeClaims();
    this.followerClaims.clear();
    this.leaderLinks = new Set();
    this.deps.registry.setSignalRelay(null);
    this.deps.registry.setSignalForward(null);
  }

  /**
   * Follower: the leader's roster arrived. Its open links are the users of
   * its linked peers. Claims go again, so a new leader learns them.
   */
  onLeaderRoster(usernames: Iterable<string>): void {
    if (this.role !== "follower") return;
    this.leaderLinks = new Set([...usernames].filter((name) => name !== ""));
    this.postClaims();
  }

  /** Leader: a tab left; forget what it claimed. */
  dropTab(tabId: string): void {
    for (const [key, owner] of [...this.followerClaims]) {
      if (owner === tabId) this.followerClaims.delete(key);
    }
  }

  handle(message: PrincipalSignalTabMessage): void {
    if (message.type === "signal-claims") this.acceptClaims(message.fromTab, message.claims);
    else if (message.type === "signal-out") this.sendForFollower(message);
    else this.receiveFromLeader(message);
  }

  // ---- leader ----

  private acceptClaims(fromTab: string, claims: unknown[]): void {
    if (this.role !== "leader") return;
    this.dropTab(fromTab);
    for (const claim of claims.filter(isClaim).slice(0, MAX_SIGNAL_CLAIMS_PER_TAB)) {
      this.followerClaims.set(claimKey(claim.channel, claim.room, claim.peerId), fromTab);
    }
  }

  private forward(username: string, linkId: string, envelope: RtcSignalEnvelope): void {
    const toTab = this.followerClaims.get(claimKey(envelope.channel, envelope.room, envelope.to));
    if (!toTab || !username) return;
    this.deps.post({
      type: "signal-in",
      fromTab: this.deps.tabId,
      toTab,
      username,
      linkId,
      envelope,
    });
  }

  private sendForFollower(message: Extract<PrincipalSignalTabMessage, { type: "signal-out" }>) {
    if (this.role !== "leader" || !message.username) return;
    const envelope = reparse(message.envelope);
    if (!envelope) return;
    // A follower sends only as a peer id it claimed.
    const owner = this.followerClaims.get(claimKey(envelope.channel, envelope.room, envelope.from));
    if (owner !== message.fromTab) return;
    this.deps.registry.sendToUsername(message.username, envelope);
  }

  // ---- follower ----

  private postClaims(): void {
    this.deps.post({
      type: "signal-claims",
      fromTab: this.deps.tabId,
      claims: this.deps.registry.signalPeerClaims(),
    });
  }

  private sendThroughLeader(username: string, envelope: RtcSignalEnvelope): number {
    if (this.role !== "follower" || !this.leaderLinks.has(username)) return 0;
    this.deps.post({ type: "signal-out", fromTab: this.deps.tabId, username, envelope });
    return 1;
  }

  private receiveFromLeader(message: Extract<PrincipalSignalTabMessage, { type: "signal-in" }>) {
    if (this.role !== "follower" || message.toTab !== this.deps.tabId) return;
    const envelope = reparse(message.envelope);
    if (!envelope) return;
    if (typeof message.username !== "string" || message.username === "") {
      rtcLog({ channel: envelope.channel, peerId: null }, "peer-link-signal-dropped", {
        reason: "no-link-user",
        from: envelope.from,
      });
      return;
    }
    this.deps.registry.receiveSignal(message.username, message.linkId, envelope);
  }
}
