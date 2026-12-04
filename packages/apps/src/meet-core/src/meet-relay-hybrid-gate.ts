import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";

/**
 * Hybrid forwarding (#2566): may the link to this child carry the sender's
 * stream? A re-encoded slot adapts its bitrate to the link; a forwarded one
 * cannot, so a link sized for a small re-encode chokes on the uplift stream
 * and the child's picture stops. So a child the plan wants forwarded starts
 * re-encoded with a raised bitrate (the link probes up), and is forwarded
 * only once the link's measured rate covers the stream with a margin. It
 * goes back to re-encoding when the rate stays below the stream, or when the
 * worker saw no forwarded frame go out for a while (watchdog).
 */
export const HYBRID_GATE_TUNING = {
  /** Start forwarding only with this share above the uplift stream free on the link. */
  startMargin: 0.25,
  /** The link must cover that this long before forwarding starts. */
  confirmMs: 1000,
  /** Forwarding stops when the link stays below the stream this long. */
  dropMs: 2000,
  /** After a stop, no new start on that link for this long. */
  cooldownMs: 10_000,
  /** The re-encoded slot's bitrate while the link probes up. */
  probeBps: 2_500_000,
} as const;

export type HybridGateDecision = {
  /** Tell the worker to forward to this child. */
  forward: boolean;
  /** Raise the re-encoded slot's bitrate, so the link probes up. */
  probe: boolean;
};

type Gate = {
  allowed: boolean;
  okSince: number | null;
  lowSince: number | null;
  blockedUntil: number;
};

export class HybridLinkGate {
  private readonly gates = new Map<string, Gate>();

  /**
   * `want`: the plan names this child in `fw`. `linkBps`: the link's
   * `availableOutgoingBitrate`, or null when there is none yet.
   */
  decide(kid: string, want: boolean, linkBps: number | null, now: number): HybridGateDecision {
    const gate = this.gate(kid);
    const stream = MEET_RELAY_TUNING.upliftBps;
    if (!want) {
      gate.allowed = false;
      gate.okSince = null;
      gate.lowSince = null;
      return { forward: false, probe: false };
    }
    if (gate.allowed) {
      if (linkBps !== null && linkBps < stream) {
        gate.lowSince ??= now;
        if (now - gate.lowSince >= HYBRID_GATE_TUNING.dropMs) {
          this.block(gate, now);
          return { forward: false, probe: false };
        }
      } else {
        gate.lowSince = null;
      }
      return { forward: true, probe: false };
    }
    if (now < gate.blockedUntil) return { forward: false, probe: false };
    const need = stream * (1 + HYBRID_GATE_TUNING.startMargin);
    if (linkBps !== null && linkBps >= need) {
      gate.okSince ??= now;
      if (now - gate.okSince >= HYBRID_GATE_TUNING.confirmMs) {
        gate.allowed = true;
        gate.okSince = null;
        gate.lowSince = null;
        return { forward: true, probe: false };
      }
    } else {
      gate.okSince = null;
    }
    return { forward: false, probe: true };
  }

  /** The worker sent no forwarded frame to this child for a while: re-encode, and wait. */
  stalled(kid: string, now: number): void {
    this.block(this.gate(kid), now);
  }

  drop(kid: string): void {
    this.gates.delete(kid);
  }

  private block(gate: Gate, now: number): void {
    gate.allowed = false;
    gate.okSince = null;
    gate.lowSince = null;
    gate.blockedUntil = now + HYBRID_GATE_TUNING.cooldownMs;
  }

  private gate(kid: string): Gate {
    let gate = this.gates.get(kid);
    if (!gate) {
      gate = {
        allowed: false,
        okSince: null,
        lowSince: null,
        blockedUntil: Number.NEGATIVE_INFINITY,
      };
      this.gates.set(kid, gate);
    }
    return gate;
  }
}
