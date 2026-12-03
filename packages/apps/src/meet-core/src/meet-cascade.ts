/**
 * SPIKE (spike/meet-cascade): a one-level relay tree for camera video.
 *
 * A sender with more than K shown viewers picks up to R strong viewers as
 * relays. Each relay forwards the sender's received video track to up to F
 * children on the relay slot of its existing link (`replaceTrack`, no new
 * offer), re-encoded at each child's view hint. Audio stays direct.
 * Behind `localStorage["wgw.spike.meetCascade"] = "1"`. Not product code.
 *
 * Frames on the `meet` data channel:
 *   cx-cap   {relay}                          everyone, on channel open
 *   cx-relay {src, ep, kids: {id: view}}      sender → relay (kids may be empty = stop)
 *   cx-via   {src, ep, relay|null}            sender → child
 *   cx-ok    {src, ep, relay}                 child → sender: relayed frames arrive, pause direct
 *   cx-direct{src, ep}                        child → sender: fell back, resume direct
 */
import { cascadeEnabled, relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { selectedPairIsRelay } from "@/lib/rtc/stats";
import type { MeetViewHints, StoredViewHint } from "@/meet-core/src/meet-send-encoding";
import { hintEncodingForView, hintPeerCount, viewNeedPx } from "@/meet-core/src/meet-video-hints";
import { profileForPeerCount } from "@/meet-core/src/meet-video-sender";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";

export type CascadeHost = {
  myId: () => string | null;
  peerIds: () => string[];
  pc: (id: string) => RTCPeerConnection | null;
  remoteStream: (id: string) => MediaStream | null;
  send: (id: string, frame: object) => void;
  hints: () => MeetViewHints;
  cameraOn: () => boolean;
  /** A screen share is published on the video sender. */
  sharing: () => boolean;
  refreshEncodings: () => void;
};

function num(key: string, fallback: number): number {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

type Ev = [number, string, Record<string, unknown>?];

type ChildState = {
  relay: string;
  ep: number;
  swapped: boolean;
  lastFrames: number;
  lastProgressAt: number;
  directTrack: MediaStreamTrack | null;
  holdUntil: number;
  stallMs: number;
};

export class MeetCascade {
  private host: CascadeHost | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private childTimer: ReturnType<typeof setInterval> | null = null;
  readonly K = num("wgw.spike.cascadeK", 4);
  readonly R = num("wgw.spike.cascadeR", 2);
  readonly F = num("wgw.spike.cascadeF", 6);
  readonly stallMs = num("wgw.spike.cascadeStallMs", 1000);
  /** Step two: the sender sends relays its top rung (within the admin cap) at this bitrate. 0 = off. */
  readonly upliftBps = num("wgw.spike.cascadeUpliftBps", 0);
  private ep = 0;
  readonly events: Ev[] = [];
  /** remote → may relay (from its cx-cap). */
  private readonly caps = new Map<string, boolean>();
  // Sender side.
  private plan: { relays: Map<string, string[]>; via: Map<string, string> } = {
    relays: new Map(),
    via: new Map(),
  };
  private readonly sentRelay = new Map<string, string>();
  private readonly sentVia = new Map<string, string>();
  /** Children that confirmed relayed frames: their direct link is paused. */
  private readonly acked = new Map<string, string>();
  /** Children that fell back: direct only until this time. */
  private readonly directUntil = new Map<string, number>();
  // Relay side: src → kids with their views.
  private readonly relayFor = new Map<string, Record<string, MeetDcView>>();
  /** Relay side: src → share parameters when the source is a screen share. */
  private readonly relayShare = new Map<string, { bps: number; fps: number }>();
  private readonly relayParams = new Map<string, string>();
  // Child side: src → state.
  private readonly child = new Map<string, ChildState>();
  private readonly relayTracks = new Map<string, MediaStreamTrack>();

  enabled(): boolean {
    return cascadeEnabled();
  }

  private log(kind: string, data?: Record<string, unknown>): void {
    this.events.push([Date.now(), kind, data]);
    if (this.events.length > 2000) this.events.splice(0, 500);
  }

  attach(host: CascadeHost): void {
    if (!this.enabled()) return;
    this.host = host;
    this.timer = setInterval(() => void this.tick(), 1000);
    this.childTimer = setInterval(() => void this.childTick(), 100);
    (globalThis as Record<string, unknown>).__wgwCascade = this;
  }

  detach(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.childTimer) clearInterval(this.childTimer);
    this.timer = null;
    this.childTimer = null;
    this.host = null;
  }

  canRelay(): boolean {
    if (!this.enabled()) return false;
    if (globalThis.localStorage?.getItem("wgw.spike.cascadeNoRelay") === "1") return false;
    const coarse = globalThis.matchMedia?.("(pointer: coarse)").matches ?? false;
    const mobileUa = /Mobi|Android|iPhone|iPad/i.test(globalThis.navigator?.userAgent ?? "");
    const cores = globalThis.navigator?.hardwareConcurrency ?? 0;
    return !coarse && !mobileUa && cores >= 4;
  }

  onChannelOpen(remoteId: string): void {
    if (!this.host) return;
    this.host.send(remoteId, { t: "cx-cap", v: 1, relay: this.canRelay() });
    // A plan already sent to this id may have been lost with an old channel.
    this.sentRelay.delete(remoteId);
    this.sentVia.delete(remoteId);
  }

  peerLeft(remoteId: string): void {
    if (!this.host) return;
    this.caps.delete(remoteId);
    this.acked.delete(remoteId);
    this.sentRelay.delete(remoteId);
    this.sentVia.delete(remoteId);
    for (const [kid, relay] of this.acked) {
      if (relay === remoteId) {
        this.acked.delete(kid);
        this.log("sender-relay-gone", { kid, relay });
      }
    }
    this.relayFor.delete(remoteId);
    const st = this.child.get(remoteId);
    if (st) this.child.delete(remoteId);
    for (const [src, s] of this.child) {
      if (s.relay === remoteId) this.fallBack(src, s, "relay-left");
    }
    this.relayTracks.delete(remoteId);
    this.host.refreshEncodings();
    void this.tick();
  }

  onRelaySlotTrack(remoteId: string, track: MediaStreamTrack): void {
    this.relayTracks.set(remoteId, track);
  }

  /** Returns true when the frame was a cascade frame. */
  handleFrame(remoteId: string, raw: string): boolean {
    if (!raw.startsWith('{"t":"cx-')) return false;
    if (!this.host) return true;
    let f: Record<string, unknown>;
    try {
      f = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return true;
    }
    switch (f.t) {
      case "cx-cap":
        this.caps.set(remoteId, f.relay === true);
        break;
      case "cx-relay":
        if (f.share && typeof f.share === "object")
          this.relayShare.set(remoteId, f.share as { bps: number; fps: number });
        else this.relayShare.delete(remoteId);
        this.onRelayPlan(remoteId, (f.kids as Record<string, MeetDcView>) ?? {});
        break;
      case "cx-via":
        this.onVia(
          remoteId,
          typeof f.relay === "string" ? f.relay : null,
          Number(f.ep),
          f.share === true,
        );
        break;
      case "cx-ok":
        if (this.plan.via.get(remoteId) === f.relay) {
          this.acked.set(remoteId, String(f.relay));
          this.log("sender-ack", { kid: remoteId, relay: f.relay });
          this.host.refreshEncodings();
        }
        break;
      case "cx-direct":
        this.acked.delete(remoteId);
        this.directUntil.set(remoteId, Date.now() + 30_000);
        this.log("sender-kid-direct", { kid: remoteId });
        this.host.refreshEncodings();
        void this.tick();
        break;
      default:
        break;
    }
    return true;
  }

  // ---------------- sender ----------------

  private shownViewers(): string[] {
    const host = this.host;
    if (!host) return [];
    const hints = host.hints();
    return host.peerIds().filter((id) => {
      const h = hints.get(id);
      return h && h.pc === host.pc(id) && h.view.on;
    });
  }

  private async tick(): Promise<void> {
    const host = this.host;
    if (!host) return;
    void this.applyRelay();
    const viewers = this.shownViewers().sort();
    const relays = new Map<string, string[]>();
    const via = new Map<string, string>();
    if ((host.cameraOn() || host.sharing()) && viewers.length > this.K) {
      const now = Date.now();
      const candidates: string[] = [];
      for (const id of viewers) {
        if (!this.caps.get(id)) continue;
        const pc = host.pc(id);
        if (!pc || pc.connectionState !== "connected") continue;
        let relayed = false;
        try {
          relayed = await selectedPairIsRelay(pc);
        } catch {
          relayed = true;
        }
        if (!relayed) candidates.push(id);
      }
      for (const id of candidates.slice(0, this.R)) relays.set(id, []);
      const relayIds = [...relays.keys()];
      let i = 0;
      for (const id of viewers) {
        if (relays.has(id) || relayIds.length === 0) continue;
        if ((this.directUntil.get(id) ?? 0) > now) continue;
        // Round robin over relays that still have room.
        for (let tries = 0; tries < relayIds.length; tries += 1) {
          const r = relayIds[(i + tries) % relayIds.length] as string;
          const kids = relays.get(r) as string[];
          if (kids.length < this.F) {
            kids.push(id);
            via.set(id, r);
            i = (i + tries + 1) % relayIds.length;
            break;
          }
        }
      }
      for (const [r, kids] of relays) if (kids.length === 0) relays.delete(r);
    }
    this.plan = { relays, via };
    const hints = host.hints();
    const known = new Set([...this.sentRelay.keys(), ...relays.keys()]);
    for (const r of known) {
      const kids = relays.get(r) ?? [];
      const views: Record<string, MeetDcView> = {};
      for (const k of kids) views[k] = hints.get(k)?.view ?? { on: false };
      const share = host.sharing() ? this.shareParams() : null;
      const sig = JSON.stringify([views, share]);
      if (this.sentRelay.get(r) === sig) continue;
      this.ep += 1;
      host.send(r, { t: "cx-relay", v: 1, src: host.myId(), ep: this.ep, kids: views, share });
      if (kids.length === 0) this.sentRelay.delete(r);
      else this.sentRelay.set(r, sig);
      this.log("sender-plan-relay", { relay: r, kids });
    }
    const knownKids = new Set([...this.sentVia.keys(), ...via.keys()]);
    for (const k of knownKids) {
      const r = via.get(k) ?? null;
      const share = host.sharing();
      const sig = r ? `${r}|${share}` : null;
      if ((this.sentVia.get(k) ?? null) === sig) continue;
      host.send(k, { t: "cx-via", v: 1, src: host.myId(), ep: this.ep, relay: r, share });
      if (r && sig) this.sentVia.set(k, sig);
      else this.sentVia.delete(k);
      if (r === null || this.acked.get(k) !== r) this.acked.delete(k);
    }
    host.refreshEncodings();
  }

  /** The share's own per-link cap, read from a direct (non-relay) link's sender. */
  private shareParams(): { bps: number; fps: number } {
    const host = this.host;
    for (const id of host?.peerIds() ?? []) {
      if (this.plan.relays.has(id)) continue;
      const pc = host?.pc(id);
      if (!pc) continue;
      const slot = relaySlotOf(pc);
      const sender = pc.getSenders().find((x) => x.track?.kind === "video" && x !== slot?.sender);
      const e = sender?.getParameters().encodings?.[0];
      if (e?.maxBitrate) return { bps: e.maxBitrate, fps: e.maxFramerate ?? 8 };
    }
    return { bps: 1_200_000, fps: 8 };
  }

  /**
   * Hints the sender applies: a child served by a relay is paused; a relay
   * gets the largest view among itself and its children.
   */
  adjustHints(hints: MeetViewHints): MeetViewHints {
    if (!this.host || (this.acked.size === 0 && this.plan.relays.size === 0)) return hints;
    const out: MeetViewHints = new Map(hints);
    for (const [kid, relay] of this.acked) {
      const stored = hints.get(kid);
      if (stored && this.plan.via.get(kid) === relay)
        out.set(kid, { pc: stored.pc, view: { on: false } });
    }
    for (const [relay, kids] of this.plan.relays) {
      const own = hints.get(relay);
      if (!own) continue;
      let best: StoredViewHint = own;
      for (const k of kids) {
        const v = hints.get(k)?.view;
        if (v?.on && (!best.view.on || viewNeedPx(v) > viewNeedPx(best.view)))
          best = { pc: own.pc, view: v };
      }
      // Uplift: a featured 1080-px view maps to the top rung; the admin ceiling still clamps it.
      const view: MeetDcView =
        this.upliftBps > 0 ? { on: true, w: 1920, h: 1080, dpr: 1, feat: true } : best.view;
      out.set(relay, { pc: own.pc, view });
    }
    return out;
  }

  /** Step two: after the normal apply, raise the bitrate cap on relay links. */
  async afterApply(): Promise<void> {
    const host = this.host;
    if (!host || this.upliftBps <= 0) return;
    for (const relay of this.plan.relays.keys()) {
      const pc = host.pc(relay);
      if (!pc) continue;
      const slot = relaySlotOf(pc);
      const sender = pc.getSenders().find((x) => x.track?.kind === "video" && x !== slot?.sender);
      if (!sender) continue;
      const params = sender.getParameters();
      const e = params.encodings?.[0];
      if (!e || e.active === false || e.maxBitrate === this.upliftBps) continue;
      e.maxBitrate = this.upliftBps;
      try {
        await sender.setParameters(params);
      } catch {
        // Next refresh.
      }
    }
  }

  // ---------------- relay ----------------

  private onRelayPlan(src: string, kids: Record<string, MeetDcView>): void {
    const host = this.host;
    if (!host) return;
    const before = this.relayFor.get(src) ?? {};
    if (Object.keys(kids).length === 0) this.relayFor.delete(src);
    else this.relayFor.set(src, kids);
    this.log("relay-plan", { src, kids: Object.keys(kids) });
    for (const k of Object.keys(before)) {
      if (k in kids) continue;
      const slot = host.pc(k) ? relaySlotOf(host.pc(k) as RTCPeerConnection) : null;
      void slot?.sender.replaceTrack(null);
      this.relayParams.delete(k);
    }
    void this.applyRelay();
  }

  private sourceTrack(src: string): MediaStreamTrack | null {
    const pc = this.host?.pc(src);
    if (!pc) return null;
    const relay = relaySlotOf(pc);
    const t = pc.getTransceivers().find((x) => x !== relay && x.receiver.track?.kind === "video");
    return t?.receiver.track ?? null;
  }

  private async sourceHeight(src: string): Promise<number> {
    const pc = this.host?.pc(src);
    if (!pc) return 720;
    const relay = relaySlotOf(pc);
    const t = pc.getTransceivers().find((x) => x !== relay && x.receiver.track?.kind === "video");
    if (!t) return 720;
    let h = 0;
    (await t.receiver.getStats()).forEach((r: { type: string; frameHeight?: number }) => {
      if (r.type === "inbound-rtp" && r.frameHeight) h = r.frameHeight;
    });
    return h || 720;
  }

  private async applyRelay(): Promise<void> {
    const host = this.host;
    if (!host) return;
    for (const [src, kids] of this.relayFor) {
      const track = this.sourceTrack(src);
      if (!track) continue;
      const srcH = await this.sourceHeight(src);
      for (const [kid, view] of Object.entries(kids)) {
        const pc = host.pc(kid);
        const slot = pc ? relaySlotOf(pc) : null;
        if (!slot) continue;
        if (slot.sender.track !== track) {
          await slot.sender.replaceTrack(track);
          this.log("relay-forward", { src, kid });
        }
        const share = this.relayShare.get(src);
        const enc = hintEncodingForView(view, "p720");
        const sig = `${srcH}|${JSON.stringify(enc)}|${JSON.stringify(share ?? null)}`;
        if (this.relayParams.get(kid) === sig) continue;
        const params = slot.sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        const e = params.encodings[0] as RTCRtpEncodingParameters;
        if (share) {
          // The share's own target flows through: 720p, its fps and bitrate, text detail.
          track.contentHint = "detail";
          params.degradationPreference = "maintain-resolution";
          e.active = view.on !== false;
          // Per child, as the sender would for that link: a featured view counts as one peer (#2464).
          const others = Math.max(1, this.host?.peerIds().length ?? 1);
          const childProfile = profileForPeerCount(hintPeerCount(view, others));
          e.maxBitrate = VIDEO_PROFILE_SPECS[childProfile].maxBitrate ?? share.bps;
          e.maxFramerate = share.fps;
          e.scaleResolutionDownBy = srcH > 720 ? srcH / 720 : 1;
        } else if (enc === "paused") e.active = false;
        else {
          e.active = true;
          e.maxBitrate = enc.maxBitrate;
          e.maxFramerate = enc.maxFramerate;
          e.scaleResolutionDownBy = enc.height < srcH ? srcH / enc.height : 1;
        }
        try {
          await slot.sender.setParameters(params);
          this.relayParams.set(kid, sig);
        } catch {
          // Applied again on the next tick.
        }
      }
    }
  }

  // ---------------- child ----------------

  private onVia(src: string, relay: string | null, ep: number, share = false): void {
    const prev = this.child.get(src);
    this.log("child-via", { src, relay, ep, share });
    // A share can be static for seconds: only the link state and a long stall count.
    const stallMs = share ? Math.max(this.stallMs, 6000) : this.stallMs;
    if (prev && prev.relay === relay) {
      prev.stallMs = stallMs;
      return;
    }
    if (prev && prev.relay !== relay) this.fallBack(src, prev, "replanned", false);
    if (!relay) {
      this.child.delete(src);
      return;
    }
    this.child.set(src, {
      relay,
      ep,
      swapped: false,
      lastFrames: -1,
      lastProgressAt: Date.now(),
      directTrack: null,
      holdUntil: 0,
      stallMs,
    });
  }

  private async relayedFrames(relay: string): Promise<{ frames: number; connected: boolean }> {
    const pc = this.host?.pc(relay);
    const slot = pc ? relaySlotOf(pc) : null;
    if (!pc || !slot) return { frames: -1, connected: false };
    let frames = 0;
    (await slot.receiver.getStats()).forEach((r: { type: string; framesDecoded?: number }) => {
      if (r.type === "inbound-rtp") frames = r.framesDecoded ?? 0;
    });
    return { frames, connected: pc.connectionState === "connected" };
  }

  private swap(stream: MediaStream, out: MediaStreamTrack | null, inn: MediaStreamTrack): void {
    if (out && out !== inn) stream.removeTrack(out);
    if (!stream.getTracks().includes(inn)) stream.addTrack(inn);
    // Script track changes fire no addtrack: rebind the elements showing this stream.
    for (const el of Array.from(document.querySelectorAll("video"))) {
      if (el.srcObject === stream) {
        el.srcObject = stream;
        void el.play().catch(() => {});
      }
    }
  }

  private fallBack(src: string, st: ChildState, why: string, tell = true): void {
    const host = this.host;
    if (!host) return;
    if (st.swapped) {
      const stream = host.remoteStream(src);
      const direct = this.sourceTrack(src) ?? st.directTrack;
      const relayed = stream?.getVideoTracks().find((t) => t !== direct) ?? null;
      if (stream && direct) this.swap(stream, relayed, direct);
      st.swapped = false;
    }
    this.log("child-fallback", { src, relay: st.relay, why });
    if (tell) host.send(src, { t: "cx-direct", v: 1, src, ep: st.ep });
    this.child.delete(src);
  }

  private async childTick(): Promise<void> {
    const host = this.host;
    if (!host) return;
    for (const [src, st] of [...this.child]) {
      const { frames, connected } = await this.relayedFrames(st.relay);
      const now = Date.now();
      if (frames > st.lastFrames) {
        st.lastFrames = frames;
        st.lastProgressAt = now;
      }
      if (!st.swapped) {
        if (frames > 0 && connected) {
          const stream = host.remoteStream(src);
          const pc = host.pc(st.relay);
          const relayed = pc ? relaySlotOf(pc)?.receiver.track : null;
          if (!stream || !relayed) continue;
          st.directTrack = stream.getVideoTracks().find((t) => t !== relayed) ?? null;
          this.swap(stream, st.directTrack, relayed);
          st.swapped = true;
          this.log("child-swapped", { src, relay: st.relay });
          host.send(src, { t: "cx-ok", v: 1, src, ep: st.ep, relay: st.relay });
        } else if (now - st.lastProgressAt > 5000) {
          this.fallBack(src, st, "never-started");
        }
        continue;
      }
      if (!connected || now - st.lastProgressAt > st.stallMs) {
        this.fallBack(src, st, connected ? "stall" : "relay-link-down");
      }
    }
  }

  /** Harness: the video track this page currently shows for `src`, and its receiver. */
  shownReceiver(src: string): RTCRtpReceiver | null {
    const host = this.host;
    if (!host) return null;
    const track = host.remoteStream(src)?.getVideoTracks()[0];
    if (!track) return null;
    for (const id of host.peerIds()) {
      const pc = host.pc(id);
      const r = pc?.getReceivers().find((x) => x.track === track);
      if (r) return r;
    }
    return null;
  }

  state(): Record<string, unknown> {
    return {
      relays: Object.fromEntries(this.plan.relays),
      acked: Object.fromEntries(this.acked),
      relayFor: Object.fromEntries([...this.relayFor].map(([s, k]) => [s, Object.keys(k)])),
      child: Object.fromEntries(
        [...this.child].map(([s, c]) => [s, { relay: c.relay, swapped: c.swapped }]),
      ),
    };
  }
}

export const meetCascade = new MeetCascade();
