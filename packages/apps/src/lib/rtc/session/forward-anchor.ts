/**
 * Anchor and sponsor choice for forwarded signaling (#2546, spec "Anchor and
 * sponsor choice"). Pure functions: every client computes the same anchor for a
 * peer from the same roster without talking.
 */

/** cyrb53: a small 53-bit string hash. Deterministic across browsers; not a security property. */
export function cyrb53(text: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * P's anchor: among the eligible ids other than P, the one with the lowest
 * `cyrb53(room, P, Q)`; ties go to the lower id. Null when nobody is eligible.
 */
export function anchorOf(room: string, peerId: string, eligible: Iterable<string>): string | null {
  let best: string | null = null;
  let bestHash = Number.POSITIVE_INFINITY;
  for (const id of eligible) {
    if (id === peerId) continue;
    const hash = cyrb53(`${room}\n${peerId}\n${id}`);
    if (hash < bestHash || (hash === bestHash && best !== null && id < best)) {
      best = id;
      bestHash = hash;
    }
  }
  return best;
}

export type SponsorChoiceInput = {
  room: string;
  me: string;
  to: string;
  /** Every roster id plus this tab's own id. */
  ids: Iterable<string>;
  /** Carries cap `fwd` and an `fp` (this tab: declared `forward` and holds a certificate). */
  eligible: (id: string) => boolean;
  /** This tab holds an open mesh channel to `id`. */
  open: (id: string) => boolean;
  /** This tab is still bringing a connection to `id` up. */
  connecting: (id: string) => boolean;
  /** The pair's own link to `id` is up (ICE connected and its mesh channel open). */
  connected: (id: string) => boolean;
  /**
   * A rebuild offer (#2947 watchdog, pair not connected): skips the anchor clause so a
   * stalled anchor link is rebuilt through a surviving channel too.
   */
  rebuild?: boolean;
};

export type SponsorChoice =
  | { kind: "http" }
  | { kind: "sponsor"; via: string }
  /** No open channel yet: wait for the channel to `via` (this tab's anchor) to open. */
  | { kind: "hold"; via: string };

/**
 * Where a signal from `me` to `to` goes, after a presence link was ruled out
 * (spec "Sponsor choice", rules 1 and 3 to 8): PHP for a connected pair, the
 * anchor pair and peers without `fwd`; else through `to`'s anchor, else through
 * this tab's anchor, else through any other open eligible peer (lowest hash for
 * `to`), else hold while this tab's anchor is still connecting and nothing is
 * open, else PHP.
 */
export function chooseSponsor(input: SponsorChoiceInput): SponsorChoice {
  const { room, me, to } = input;
  if (input.connected(to)) return { kind: "http" };
  if (!input.eligible(me) || !input.eligible(to)) return { kind: "http" };
  const eligible = [...input.ids].filter((id) => id === me || input.eligible(id));
  if (!eligible.includes(me)) eligible.push(me);
  const anchorOfTo = anchorOf(room, to, eligible);
  const anchorOfMe = anchorOf(room, me, eligible);
  if (!input.rebuild && (anchorOfTo === me || anchorOfMe === to)) return { kind: "http" };
  if (anchorOfTo && anchorOfTo !== me && input.open(anchorOfTo))
    return { kind: "sponsor", via: anchorOfTo };
  if (anchorOfMe && anchorOfMe !== to && input.open(anchorOfMe)) {
    return { kind: "sponsor", via: anchorOfMe };
  }
  const remaining = eligible.filter((id) => id !== me && id !== to && input.open(id));
  const via = anchorOf(room, to, remaining);
  if (via) return { kind: "sponsor", via };
  if (anchorOfMe && anchorOfMe !== to && input.connecting(anchorOfMe)) {
    return { kind: "hold", via: anchorOfMe };
  }
  return { kind: "http" };
}
