/**
 * Which peer connection a signal belongs to (#2937).
 *
 * Every `RTCPeerConnection` gets a tag when it is created: its birth time and a
 * random part. Offers, answers and ICE candidates carry the sender's tag on the
 * wire, and an answer names the offer it answers. A rebuilt connection can then
 * tell its own signals from the ones its predecessor left in the mailbox: an
 * answer to an older offer, candidates of a closed connection, or an offer from
 * a connection the other side has already replaced.
 *
 * All fields are optional. A peer that sends none (an older client) is handled
 * as before.
 *
 * Wire fields, next to `type` and `sdp` (or in each candidate object):
 * - `lid`: the sender's connection tag;
 * - `seq`: the offer's number on that connection (offers only);
 * - `re`, `rn`: the `lid` and `seq` of the offer this answers (answers only).
 */

export type LinkTags = {
  lid?: string;
  seq?: number;
  re?: string;
  rn?: number;
};

const TAG = /^([0-9a-z]{1,12})\.[0-9a-z]{1,16}$/;

/**
 * Birth time for a new tag: wall-clock ms at page load plus a clock that never
 * steps back, so a clock fix after the network returns cannot make a rebuilt
 * connection sort older than the one it replaces.
 */
export function linkTagClock(): number {
  if (typeof performance !== "undefined" && Number.isFinite(performance.timeOrigin)) {
    return performance.timeOrigin + performance.now();
  }
  return Date.now();
}

/** A new connection tag: birth time (base 36 ms) and a random part. */
export function newLinkTag(now = Date.now(), random: () => number = Math.random): string {
  const part = Math.floor(random() * 36 ** 8)
    .toString(36)
    .padStart(8, "0");
  return `${Math.max(0, Math.floor(now)).toString(36)}.${part}`;
}

/** Birth time of a tag, or null when it is not one. */
export function linkTagBirth(tag: string): number | null {
  const match = TAG.exec(tag);
  if (!match?.[1]) return null;
  return parseInt(match[1], 36);
}

/** `tag` was born strictly before `than`. Unknown formats are never older. */
export function isOlderLinkTag(tag: string, than: string): boolean {
  const a = linkTagBirth(tag);
  const b = linkTagBirth(than);
  return a !== null && b !== null && a < b;
}

function tagString(value: unknown): string | undefined {
  return typeof value === "string" && TAG.test(value) ? value : undefined;
}

function tagNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** The tags of an offer, answer or candidate payload; missing ones are undefined. */
export function readLinkTags(payload: unknown): LinkTags {
  if (!payload || typeof payload !== "object") return {};
  const row = payload as Record<string, unknown>;
  return {
    lid: tagString(row.lid),
    seq: tagNumber(row.seq),
    re: tagString(row.re),
    rn: tagNumber(row.rn),
  };
}

/** A session description with tags, as a plain object (a live description does not spread). */
export function tagDescription(
  description: RTCSessionDescriptionInit | null,
  tags: LinkTags,
): (RTCSessionDescriptionInit & LinkTags) | null {
  if (!description) return null;
  const tagged: RTCSessionDescriptionInit & LinkTags = {
    type: description.type,
    sdp: description.sdp,
  };
  if (tags.lid !== undefined) tagged.lid = tags.lid;
  if (tags.seq !== undefined) tagged.seq = tags.seq;
  if (tags.re !== undefined) tagged.re = tags.re;
  if (tags.rn !== undefined) tagged.rn = tags.rn;
  return tagged;
}

/** A local candidate with the sender's tag. Browsers ignore the extra member. */
export function tagCandidate(
  candidate: RTCIceCandidateInit,
  lid: string,
): RTCIceCandidateInit & { lid: string } {
  return { ...candidate, lid };
}

/** The candidate as `addIceCandidate` takes it, without the tag. */
export function untagCandidate(candidate: RTCIceCandidateInit): RTCIceCandidateInit {
  if (!("lid" in candidate)) return candidate;
  const { lid: _lid, ...rest } = candidate as RTCIceCandidateInit & { lid?: unknown };
  return rest;
}

/**
 * Whether a candidate belongs to the remote connection this entry talks to.
 * Untagged candidates, and any candidate before the remote tag is known, do.
 */
export function candidateMatches(candidate: RTCIceCandidateInit, remoteTag: string | undefined) {
  const lid = readLinkTags(candidate).lid;
  return lid === undefined || remoteTag === undefined || lid === remoteTag;
}

/** The tag fields a peer entry keeps. */
export type LinkTagState = {
  pc: RTCPeerConnection;
  /** This connection's tag, sent with its offers, answers and candidates. */
  localTag?: string;
  /** Offers made on this connection so far; the last one's number goes out as `seq`. */
  offerSeq?: number;
  /** The remote connection's tag, from the offer or answer applied last. */
  remoteTag?: string;
  /** `seq` of the remote offer applied last, echoed as `rn` in the answer. */
  remoteSeq?: number;
};

/** The connection's new local offer with its tags; counts the offer. */
export function localOfferPayload(
  entry: LinkTagState,
  description: RTCSessionDescriptionInit | null = entry.pc.localDescription,
): RTCSessionDescriptionInit | null {
  if (entry.localTag === undefined) return description;
  entry.offerSeq = (entry.offerSeq ?? 0) + 1;
  return tagDescription(description, { lid: entry.localTag, seq: entry.offerSeq });
}

/** The connection's local answer, naming the offer it answers. */
export function localAnswerPayload(entry: LinkTagState): RTCSessionDescriptionInit | null {
  const description = entry.pc.localDescription;
  if (entry.localTag === undefined) return description;
  return tagDescription(description, {
    lid: entry.localTag,
    re: entry.remoteTag,
    rn: entry.remoteTag === undefined ? undefined : entry.remoteSeq,
  });
}

/** A local candidate of this connection, tagged when the connection has a tag. */
export function tagLocalCandidate(
  entry: LinkTagState,
  candidate: RTCIceCandidateInit,
): RTCIceCandidateInit {
  return entry.localTag === undefined ? candidate : tagCandidate(candidate, entry.localTag);
}
