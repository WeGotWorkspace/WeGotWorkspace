/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPrincipalTabPresenceMessage,
  electStickyLeaderTabId,
  isPrincipalTabStale,
  PRINCIPAL_ELECTION_GRACE_MS,
  PRINCIPAL_LEADER_STALE_MS,
  PRINCIPAL_TAB_ALIVE_LOCK_PREFIX,
  PRINCIPAL_TAB_CHANNEL,
  PRINCIPAL_TAB_PING_INTERVAL_MS,
  PrincipalTabCoordinator,
  pruneStalePrincipalTabs,
  resolvePrincipalLeaderClaim,
  shouldResignPrincipalOnHide,
  type PrincipalTabPresence,
} from "./principal-tab-sync";

class MockBroadcastChannel {
  static peers: MockBroadcastChannel[] = [];

  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(_name: string) {
    MockBroadcastChannel.peers.push(this);
  }

  postMessage(data: unknown): void {
    for (const peer of MockBroadcastChannel.peers) {
      if (peer !== this) peer.onmessage?.({ data } as MessageEvent);
    }
  }

  close(): void {
    const index = MockBroadcastChannel.peers.indexOf(this);
    if (index >= 0) MockBroadcastChannel.peers.splice(index, 1);
  }
}

/** Queues posts until `flush()` — models async BroadcastChannel delivery. */
class DeferredBroadcastChannel {
  static peers: DeferredBroadcastChannel[] = [];

  static queue: Array<{ from: DeferredBroadcastChannel; data: unknown }> = [];

  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(_name: string) {
    DeferredBroadcastChannel.peers.push(this);
  }

  postMessage(data: unknown): void {
    DeferredBroadcastChannel.queue.push({ from: this, data });
  }

  close(): void {
    const index = DeferredBroadcastChannel.peers.indexOf(this);
    if (index >= 0) DeferredBroadcastChannel.peers.splice(index, 1);
  }

  static flush(): void {
    // Drain nested replies (e.g. discovery `sendPing`) like a burst of BC tasks.
    while (DeferredBroadcastChannel.queue.length > 0) {
      const batch = DeferredBroadcastChannel.queue.splice(0);
      for (const { from, data } of batch) {
        for (const peer of DeferredBroadcastChannel.peers) {
          if (peer !== from) peer.onmessage?.({ data } as MessageEvent);
        }
      }
    }
  }
}

function tab(tabId: string, visible: boolean, lastSeen: number): PrincipalTabPresence {
  return { tabId, visible, lastSeen };
}

function handlers() {
  return {
    onBecomeLeader: vi.fn(),
    onResignLeader: vi.fn(),
    onEnvelopeFromFollower: vi.fn(),
    onEnvelopeFromLeader: vi.fn(),
    onRosterFromLeader: vi.fn(),
    onNewFollower: vi.fn(),
    onOwnerPageHide: undefined as (() => void) | undefined,
  };
}

/** The listeners one window would run; jsdom shares `window`, so call them per tab. */
function pageEvents(coordinator: PrincipalTabCoordinator) {
  const tab = coordinator as unknown as {
    onPageHide: () => void;
    onVisibilityChange: () => void;
    onPageShow: (event: { persisted: boolean }) => void;
  };
  return {
    // A reload in Chrome: `pagehide`, then `visibilitychange` while the page unloads.
    unload: () => {
      tab.onPageHide();
      tab.onVisibilityChange();
    },
    restore: () => tab.onPageShow({ persisted: true }),
  };
}

function advanceElectionGrace(): void {
  vi.advanceTimersByTime(PRINCIPAL_ELECTION_GRACE_MS);
}

describe("principal-tab-sync sticky election", () => {
  const now = 1_000_000;

  it("keeps the current leader even when hidden and another tab is visible", () => {
    const tabs = new Map<string, PrincipalTabPresence>([
      ["tab-a", tab("tab-a", false, now)],
      ["tab-b", tab("tab-b", true, now)],
    ]);
    expect(electStickyLeaderTabId(tabs, "tab-a", now)).toBe("tab-a");
  });

  it("elects the lowest tab id on cold start", () => {
    const tabs = new Map<string, PrincipalTabPresence>([
      ["tab-b", tab("tab-b", true, now)],
      ["tab-a", tab("tab-a", true, now)],
    ]);
    expect(electStickyLeaderTabId(tabs, null, now)).toBe("tab-a");
  });

  it("does not steal leadership when the known leader's pings go stale", () => {
    const tabs = new Map<string, PrincipalTabPresence>([
      ["tab-a", tab("tab-a", true, now - 10_000)],
      ["tab-b", tab("tab-b", true, now)],
    ]);
    // Chrome may throttle the hidden leader's timers — sticky keeps tab-a.
    expect(electStickyLeaderTabId(tabs, "tab-a", now)).toBe("tab-a");
    expect(isPrincipalTabStale(now - 10_000, now)).toBe(true);
  });

  it("prunes stale tabs only when electing without a known leader", () => {
    const tabs = new Map<string, PrincipalTabPresence>([
      ["tab-a", tab("tab-a", true, now - 10_000)],
      ["tab-b", tab("tab-b", true, now)],
    ]);
    expect(electStickyLeaderTabId(tabs, null, now)).toBe("tab-b");
    expect(pruneStalePrincipalTabs(tabs, now).size).toBe(1);
  });

  it("never resigns on visibility hide", () => {
    expect(shouldResignPrincipalOnHide(true, false)).toBe(false);
    expect(shouldResignPrincipalOnHide(true, true)).toBe(false);
  });

  it("applies leave by removing the tab", () => {
    const tabs = new Map<string, PrincipalTabPresence>([["tab-a", tab("tab-a", true, now)]]);
    applyPrincipalTabPresenceMessage(tabs, { type: "tab-leave", tabId: "tab-a", at: now });
    expect(tabs.size).toBe(0);
  });

  it("adopts a remote leader claim and resolves split-brain by lex order", () => {
    expect(resolvePrincipalLeaderClaim("tab-b", false, null, "tab-a", true)).toBe("tab-a");
    expect(resolvePrincipalLeaderClaim("tab-b", true, "tab-b", "tab-a", true)).toBe("tab-a");
    expect(resolvePrincipalLeaderClaim("tab-a", true, "tab-a", "tab-b", true)).toBe("tab-a");
  });

  it("keeps running lex-min across 3+ sequential claims (any arrival order)", () => {
    // Non-ascending mid → lower → higher (classic 5 → 2 → 8): "adopt latest remote"
    // would end on tab-8; running lex-min must stay on the global min tab-2.
    let known: string | null = null;
    known = resolvePrincipalLeaderClaim("tab-observer", false, known, "tab-5", true);
    expect(known).toBe("tab-5");
    known = resolvePrincipalLeaderClaim("tab-observer", false, known, "tab-2", true);
    expect(known).toBe("tab-2");
    known = resolvePrincipalLeaderClaim("tab-observer", false, known, "tab-8", true);
    expect(known).toBe("tab-2");

    // Follower already adopted global min must not regress to a larger mid-tier claim.
    expect(resolvePrincipalLeaderClaim("tab-c", false, "tab-a", "tab-b", true)).toBe("tab-a");
    // Mid-tier leader yields to global min, then ignores a larger third claim.
    known = "tab-b";
    known = resolvePrincipalLeaderClaim("tab-b", true, known, "tab-a", true);
    expect(known).toBe("tab-a");
    known = resolvePrincipalLeaderClaim("tab-b", false, known, "tab-c", true);
    expect(known).toBe("tab-a");
    // Arrival order C then B then A from an isolated claimant still ends on A.
    known = null;
    known = resolvePrincipalLeaderClaim("tab-c", true, "tab-c", "tab-b", true);
    expect(known).toBe("tab-b");
    known = resolvePrincipalLeaderClaim("tab-c", false, known, "tab-a", true);
    expect(known).toBe("tab-a");
  });
});

describe("PrincipalTabCoordinator", () => {
  beforeEach(() => {
    MockBroadcastChannel.peers = [];
    Reflect.deleteProperty(globalThis, "BroadcastChannel");
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    MockBroadcastChannel.peers = [];
  });

  it("elects a single sticky leader across two tabs", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();

    expect(leaderA.meshLeader).toBe(true);
    expect(leaderB.meshLeader).toBe(false);
    expect(a.onBecomeLeader).toHaveBeenCalledTimes(1);
    expect(b.onBecomeLeader).not.toHaveBeenCalled();
  });

  it("keeps leadership when the leader tab becomes hidden", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));

    expect(leaderA.meshLeader).toBe(true);
    expect(a.onResignLeader).not.toHaveBeenCalled();
    expect(b.onBecomeLeader).not.toHaveBeenCalled();
  });

  it("leaves on pagehide only after this tab owns the principal session", () => {
    const hide = () =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));

    const waiting = handlers();
    waiting.onOwnerPageHide = vi.fn();
    const pending = new PrincipalTabCoordinator(waiting, "tab-pagehide-waiting");
    pending.start();
    expect(pending.meshLeader).toBe(false);
    hide();
    expect(waiting.onOwnerPageHide).not.toHaveBeenCalled();
    pending.stop();

    const owner = handlers();
    owner.onOwnerPageHide = vi.fn();
    const leader = new PrincipalTabCoordinator(owner, "tab-pagehide-owner");
    leader.start();
    advanceElectionGrace();
    expect(leader.meshLeader).toBe(true);
    hide();
    expect(owner.onOwnerPageHide).toHaveBeenCalledTimes(1);
    leader.stop();
  });

  it("hands off when the leader closes (pagehide/stop path)", () => {
    // Each real window has its own `window`; jsdom is shared, so simulate
    // leader close via stop() rather than dispatching a global pagehide.
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();

    leaderA.stop();

    expect(leaderA.meshLeader).toBe(false);
    expect(leaderB.meshLeader).toBe(true);
    expect(b.onBecomeLeader).toHaveBeenCalledTimes(1);
  });

  it("a page back from the back/forward cache joins as a follower of the sitting leader", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const followerB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    followerB.start();
    advanceElectionGrace();

    pageEvents(leaderA).unload();
    vi.advanceTimersByTime(PRINCIPAL_TAB_PING_INTERVAL_MS);
    expect(followerB.meshLeader).toBe(true);

    pageEvents(leaderA).restore();
    advanceElectionGrace();
    vi.advanceTimersByTime(PRINCIPAL_TAB_PING_INTERVAL_MS * 3);
    expect(leaderA.meshLeader).toBe(false);
    expect(leaderA.leaderTabId).toBe("tab-b");
    expect(followerB.meshLeader).toBe(true);
    leaderA.stop();
    followerB.stop();
  });

  it("a page back from the back/forward cache leads again when it is the only tab", () => {
    const a = handlers();
    const only = new PrincipalTabCoordinator(a, "tab-a");
    only.start();
    advanceElectionGrace();
    pageEvents(only).unload();
    expect(only.meshLeader).toBe(false);

    pageEvents(only).restore();
    advanceElectionGrace();
    expect(only.meshLeader).toBe(true);
    expect(a.onBecomeLeader).toHaveBeenCalledTimes(2);
    only.stop();
  });

  it("does not become leader when the sticky leader stops pinging (timer throttle)", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();
    expect(leaderA.meshLeader).toBe(true);
    expect(leaderB.meshLeader).toBe(false);

    // Simulate Chrome background-tab timer throttle: leader stops BC pings
    // without pagehide/resign. Followers must not lease-steal.
    vi.spyOn(leaderA as unknown as { sendPing: () => void }, "sendPing").mockImplementation(
      () => {},
    );

    vi.advanceTimersByTime(PRINCIPAL_LEADER_STALE_MS * 5 + PRINCIPAL_TAB_PING_INTERVAL_MS);

    expect(leaderA.meshLeader).toBe(true);
    expect(leaderB.meshLeader).toBe(false);
    expect(b.onBecomeLeader).not.toHaveBeenCalled();
  });

  it("becomes leader after explicit resign even if pings had already gone silent", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();

    vi.spyOn(leaderA as unknown as { sendPing: () => void }, "sendPing").mockImplementation(
      () => {},
    );
    vi.advanceTimersByTime(PRINCIPAL_LEADER_STALE_MS * 5 + PRINCIPAL_TAB_PING_INTERVAL_MS);
    expect(leaderB.meshLeader).toBe(false);

    leaderA.stop();

    expect(leaderB.meshLeader).toBe(true);
    expect(b.onBecomeLeader).toHaveBeenCalledTimes(1);
  });

  it("proxies follower envelope-out to the leader handler", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();

    const envelope = { v: 1 as const, kind: "typing" as const };
    leaderB.publishEnvelopeOut(envelope);

    expect(a.onEnvelopeFromFollower).toHaveBeenCalledWith({
      fromTab: "tab-b",
      envelope,
      peerId: undefined,
    });
    expect(b.onEnvelopeFromFollower).not.toHaveBeenCalled();
  });

  it("proxies leader envelope-in and roster to followers", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();

    const envelope = { v: 1 as const, kind: "presence" as const, status: "online" as const };
    leaderA.publishEnvelopeIn("peer-1", envelope);
    leaderA.publishRosterState({
      peers: [{ id: "peer-1", name: "Bob", user: "bob" }],
      selfPeerId: "peer-self",
    });

    expect(b.onEnvelopeFromLeader).toHaveBeenCalledWith({ peerId: "peer-1", envelope });
    expect(b.onRosterFromLeader).toHaveBeenCalledWith({
      peers: [{ id: "peer-1", name: "Bob", user: "bob" }],
      selfPeerId: "peer-self",
    });
    expect(a.onEnvelopeFromLeader).not.toHaveBeenCalled();
  });

  it("tells the leader once when a new tab appears", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    leaderA.start();
    advanceElectionGrace();
    expect(leaderA.meshLeader).toBe(true);
    expect(a.onNewFollower).not.toHaveBeenCalled();

    new PrincipalTabCoordinator(b, "tab-b").start();
    expect(a.onNewFollower).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(PRINCIPAL_TAB_PING_INTERVAL_MS * 2);
    expect(a.onNewFollower).toHaveBeenCalledTimes(1);
    expect(b.onNewFollower).not.toHaveBeenCalled();
  });

  it("passes the leader's targetPeerIds through to followers", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    leaderB.start();
    advanceElectionGrace();

    leaderA.publishRosterState({
      peers: [{ id: "peer-1", name: "Bob", user: "bob" }],
      selfPeerId: "peer-self",
      targetPeerIds: { bob: ["peer-1"] },
    });

    expect(b.onRosterFromLeader).toHaveBeenCalledWith(
      expect.objectContaining({ targetPeerIds: { bob: ["peer-1"] } }),
    );
  });

  it("exports the expected channel name", () => {
    expect(PRINCIPAL_TAB_CHANNEL).toBe("wgw.principal.tab");
  });
});

describe("PrincipalTabCoordinator async BroadcastChannel", () => {
  beforeEach(() => {
    DeferredBroadcastChannel.peers = [];
    DeferredBroadcastChannel.queue = [];
    Reflect.deleteProperty(globalThis, "BroadcastChannel");
    vi.stubGlobal("BroadcastChannel", DeferredBroadcastChannel);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    DeferredBroadcastChannel.peers = [];
    DeferredBroadcastChannel.queue = [];
  });

  it("a reloading leader with the lowest id does not take leadership back as it unloads", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const followerB = new PrincipalTabCoordinator(b, "tab-b");
    leaderA.start();
    followerB.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();
    expect(leaderA.meshLeader).toBe(true);
    expect(followerB.leaderTabId).toBe("tab-a");

    // The page posts its goodbye and anything else in the same task, then it is gone.
    pageEvents(leaderA).unload();
    (leaderA as unknown as { channel: DeferredBroadcastChannel | null }).channel?.close();
    DeferredBroadcastChannel.flush();
    vi.advanceTimersByTime(PRINCIPAL_TAB_PING_INTERVAL_MS * 3);
    DeferredBroadcastChannel.flush();

    expect(followerB.meshLeader).toBe(true);
    expect(followerB.leaderTabId).toBe("tab-b");
    expect(b.onResignLeader).not.toHaveBeenCalled();

    // The reloaded page (a new tab id that sorts first) follows the sitting leader.
    const c = handlers();
    const reloaded = new PrincipalTabCoordinator(c, "tab-0");
    reloaded.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();
    vi.advanceTimersByTime(PRINCIPAL_TAB_PING_INTERVAL_MS * 3);
    DeferredBroadcastChannel.flush();
    expect(reloaded.meshLeader).toBe(false);
    expect(reloaded.leaderTabId).toBe("tab-b");
    expect(followerB.meshLeader).toBe(true);
    leaderA.stop();
    followerB.stop();
    reloaded.stop();
  });

  it("second tab does not become leader when existing leader pings arrive before grace ends", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");

    leaderA.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();
    expect(leaderA.meshLeader).toBe(true);

    leaderB.start();
    // Deliver A's isLeader ping (and discovery replies) while B is still in grace.
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();

    expect(leaderA.meshLeader).toBe(true);
    expect(leaderB.meshLeader).toBe(false);
    expect(b.onBecomeLeader).not.toHaveBeenCalled();
  });

  it("newcomer with a smaller tab id does not take over from a sitting leader", () => {
    const old = handlers();
    const fresh = handlers();
    const sitting = new PrincipalTabCoordinator(old, "tab-9");
    const newcomer = new PrincipalTabCoordinator(fresh, "tab-1");

    sitting.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();
    expect(sitting.meshLeader).toBe(true);

    // The newcomer runs its first election before any BC delivery, like a real tab.
    newcomer.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();

    expect(sitting.meshLeader).toBe(true);
    expect(newcomer.meshLeader).toBe(false);
    expect(newcomer.leaderTabId).toBe("tab-9");
    expect(fresh.onBecomeLeader).not.toHaveBeenCalled();
    expect(old.onResignLeader).not.toHaveBeenCalled();
  });

  it("newcomer follows the sitting leader even when a smaller follower pings first", () => {
    const leaderHandlers = handlers();
    const followerHandlers = handlers();
    const newcomerHandlers = handlers();
    const leader = new PrincipalTabCoordinator(leaderHandlers, "tab-9");
    const follower = new PrincipalTabCoordinator(followerHandlers, "tab-5");
    // Register the follower's channel first so its reply ping is delivered first.
    follower.start();
    leader.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();
    // Cold start: lex-min wins, so make tab-9 the sitting leader explicitly.
    follower.stop();
    DeferredBroadcastChannel.flush();
    expect(leader.meshLeader).toBe(true);
    const follower2 = new PrincipalTabCoordinator(followerHandlers, "tab-5");
    follower2.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();
    expect(leader.meshLeader).toBe(true);
    expect(follower2.meshLeader).toBe(false);

    const newcomer = new PrincipalTabCoordinator(newcomerHandlers, "tab-1");
    newcomer.start();
    DeferredBroadcastChannel.flush();
    advanceElectionGrace();
    DeferredBroadcastChannel.flush();

    expect(leader.meshLeader).toBe(true);
    expect(follower2.meshLeader).toBe(false);
    expect(newcomer.meshLeader).toBe(false);
    expect(newcomer.leaderTabId).toBe("tab-9");
    expect(follower2.leaderTabId).toBe("tab-9");
  });

  it("resolves split-brain when delayed delivery lets both tabs claim leadership", () => {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");

    leaderA.start();
    advanceElectionGrace();
    // No flush yet — A elected in isolation.
    expect(leaderA.meshLeader).toBe(true);

    leaderB.start();
    advanceElectionGrace();
    // Still isolated — classic live bug before isLeader reconciliation.
    expect(leaderB.meshLeader).toBe(true);

    DeferredBroadcastChannel.flush();

    expect(leaderA.meshLeader).toBe(true);
    expect(leaderB.meshLeader).toBe(false);
    expect(b.onResignLeader).toHaveBeenCalled();
  });

  it("converges to one lex-min leader when three tabs claim simultaneously", () => {
    const a = handlers();
    const b = handlers();
    const c = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a");
    const leaderB = new PrincipalTabCoordinator(b, "tab-b");
    const leaderC = new PrincipalTabCoordinator(c, "tab-c");

    leaderA.start();
    leaderB.start();
    leaderC.start();
    advanceElectionGrace();
    // Isolated cold starts — all three claim before any BC delivery.
    expect(leaderA.meshLeader).toBe(true);
    expect(leaderB.meshLeader).toBe(true);
    expect(leaderC.meshLeader).toBe(true);

    DeferredBroadcastChannel.flush();

    expect(leaderA.meshLeader).toBe(true);
    expect(leaderB.meshLeader).toBe(false);
    expect(leaderC.meshLeader).toBe(false);
    expect(leaderA.leaderTabId).toBe("tab-a");
    expect(leaderB.leaderTabId).toBe("tab-a");
    expect(leaderC.leaderTabId).toBe("tab-a");
    expect(b.onResignLeader).toHaveBeenCalled();
    expect(c.onResignLeader).toHaveBeenCalled();

    // True leader exits while followers still hold post-reconcile state —
    // must re-elect exactly one successor (not stay stuck on each other).
    leaderA.stop();
    DeferredBroadcastChannel.flush();

    const successors = [leaderB, leaderC].filter((t) => t.meshLeader);
    expect(successors).toHaveLength(1);
    expect(successors[0]?.tabId).toBe("tab-b");
  });
});

/** Web Locks for one browser: a lock is held while its callback's promise is pending. */
class FakeLocks {
  readonly held = new Set<string>();

  queries = 0;

  request(
    name: string,
    _options: { mode?: "exclusive" },
    callback: (lock: { name: string } | null) => unknown,
  ): Promise<unknown> {
    this.held.add(name);
    return Promise.resolve(callback({ name })).finally(() => this.held.delete(name));
  }

  query() {
    this.queries += 1;
    return Promise.resolve({ held: [...this.held].map((name) => ({ name })) });
  }

  /** The browser frees a crashed tab's locks; its callback never settles. */
  crash(tabId: string): void {
    this.held.delete(PRINCIPAL_TAB_ALIVE_LOCK_PREFIX + tabId);
  }
}

/** The tab's page dies with no `pagehide`: no goodbye, no more pings, its alive lock freed. */
function crash(coordinator: PrincipalTabCoordinator, locks: FakeLocks): void {
  const tab = coordinator as unknown as {
    channel: MockBroadcastChannel | null;
    pingTimer: ReturnType<typeof setInterval> | null;
    electTimer: ReturnType<typeof setInterval> | null;
  };
  if (tab.pingTimer) clearInterval(tab.pingTimer);
  if (tab.electTimer) clearInterval(tab.electTimer);
  tab.channel?.close();
  locks.crash(coordinator.tabId);
}

describe("PrincipalTabCoordinator leader liveness (Web Locks)", () => {
  beforeEach(() => {
    MockBroadcastChannel.peers = [];
    Reflect.deleteProperty(globalThis, "BroadcastChannel");
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    MockBroadcastChannel.peers = [];
  });

  async function twoTabs(locks: FakeLocks) {
    const a = handlers();
    const b = handlers();
    const leaderA = new PrincipalTabCoordinator(a, "tab-a", PRINCIPAL_TAB_CHANNEL, locks);
    const followerB = new PrincipalTabCoordinator(b, "tab-b", PRINCIPAL_TAB_CHANNEL, locks);
    leaderA.start();
    followerB.start();
    await vi.advanceTimersByTimeAsync(PRINCIPAL_ELECTION_GRACE_MS);
    expect(leaderA.meshLeader).toBe(true);
    expect(followerB.leaderTabId).toBe("tab-a");
    return { a, b, leaderA, followerB };
  }

  it("each tab holds its alive lock until it stops", async () => {
    const locks = new FakeLocks();
    const { leaderA, followerB } = await twoTabs(locks);
    expect([...locks.held].sort()).toEqual([
      `${PRINCIPAL_TAB_ALIVE_LOCK_PREFIX}tab-a`,
      `${PRINCIPAL_TAB_ALIVE_LOCK_PREFIX}tab-b`,
    ]);
    leaderA.stop();
    followerB.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(locks.held.size).toBe(0);
  });

  it("a follower takes over within one leader timeout when the leader dies without a goodbye", async () => {
    const locks = new FakeLocks();
    const { b, leaderA, followerB } = await twoTabs(locks);

    crash(leaderA, locks);
    // Not before the leader is stale: a live leader may just be late with a ping.
    await vi.advanceTimersByTimeAsync(PRINCIPAL_LEADER_STALE_MS - PRINCIPAL_TAB_PING_INTERVAL_MS);
    expect(followerB.meshLeader).toBe(false);
    await vi.advanceTimersByTimeAsync(PRINCIPAL_TAB_PING_INTERVAL_MS * 2);

    expect(followerB.meshLeader).toBe(true);
    expect(followerB.leaderTabId).toBe("tab-b");
    expect(b.onBecomeLeader).toHaveBeenCalledTimes(1);
    followerB.stop();
  });

  it("a newcomer after the crash follows the tab that took over", async () => {
    const locks = new FakeLocks();
    const { leaderA, followerB } = await twoTabs(locks);
    crash(leaderA, locks);
    await vi.advanceTimersByTimeAsync(PRINCIPAL_LEADER_STALE_MS + PRINCIPAL_TAB_PING_INTERVAL_MS);
    expect(followerB.meshLeader).toBe(true);

    const reopened = new PrincipalTabCoordinator(handlers(), "tab-0", PRINCIPAL_TAB_CHANNEL, locks);
    reopened.start();
    await vi.advanceTimersByTimeAsync(PRINCIPAL_ELECTION_GRACE_MS + PRINCIPAL_TAB_PING_INTERVAL_MS);
    expect(reopened.meshLeader).toBe(false);
    expect(reopened.leaderTabId).toBe("tab-b");
    followerB.stop();
    reopened.stop();
  });

  it("keeps a throttled leader that holds its alive lock, however long it is silent", async () => {
    const locks = new FakeLocks();
    const { b, leaderA, followerB } = await twoTabs(locks);

    // Timer throttling: the leader stops pinging but its page (and lock) live on.
    const tab = leaderA as unknown as {
      pingTimer: ReturnType<typeof setInterval> | null;
      electTimer: ReturnType<typeof setInterval> | null;
    };
    if (tab.pingTimer) clearInterval(tab.pingTimer);
    if (tab.electTimer) clearInterval(tab.electTimer);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(followerB.meshLeader).toBe(false);
    expect(followerB.leaderTabId).toBe("tab-a");
    expect(b.onBecomeLeader).not.toHaveBeenCalled();
    expect(locks.queries).toBeGreaterThan(0);
    leaderA.stop();
    followerB.stop();
  });

  it("does not query the locks while the leader pings", async () => {
    const locks = new FakeLocks();
    const { leaderA, followerB } = await twoTabs(locks);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(locks.queries).toBe(0);
    expect(followerB.leaderTabId).toBe("tab-a");
    leaderA.stop();
    followerB.stop();
  });
});
