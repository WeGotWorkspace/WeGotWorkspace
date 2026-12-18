import { describe, expect, it, vi } from "vitest";
import {
  linkTagClock,
  candidateMatches,
  isOlderLinkTag,
  linkTagBirth,
  localAnswerPayload,
  localOfferPayload,
  newLinkTag,
  readLinkTags,
  tagCandidate,
  tagLocalCandidate,
  untagCandidate,
  type LinkTagState,
} from "@/lib/rtc/session/link-tag";

function stateWith(local: RTCSessionDescriptionInit | null, tags: Partial<LinkTagState> = {}) {
  return { pc: { localDescription: local } as RTCPeerConnection, ...tags } as LinkTagState;
}

describe("link tags", () => {
  it("carry their birth time and order by it", () => {
    const older = newLinkTag(1_000, () => 0.5);
    const newer = newLinkTag(2_000, () => 0.1);
    expect(linkTagBirth(older)).toBe(1_000);
    expect(isOlderLinkTag(older, newer)).toBe(true);
    expect(isOlderLinkTag(newer, older)).toBe(false);
    expect(isOlderLinkTag(older, older)).toBe(false);
    expect(isOlderLinkTag("junk", newer)).toBe(false);
  });

  it("read only well-formed fields", () => {
    const tag = newLinkTag(5_000);
    expect(readLinkTags({ lid: tag, seq: 2, re: tag, rn: 1 })).toEqual({
      lid: tag,
      seq: 2,
      re: tag,
      rn: 1,
    });
    expect(readLinkTags({ lid: "<script>", seq: -1, re: 7, rn: 1.5 })).toEqual({
      lid: undefined,
      seq: undefined,
      re: undefined,
      rn: undefined,
    });
    expect(readLinkTags(null)).toEqual({});
  });

  it("number each local offer and name it in the answer", () => {
    const tag = newLinkTag(1_000);
    const offerer = stateWith({ type: "offer", sdp: "o" }, { localTag: tag, offerSeq: 0 });
    expect(localOfferPayload(offerer)).toEqual({ type: "offer", sdp: "o", lid: tag, seq: 1 });
    expect(localOfferPayload(offerer)).toMatchObject({ seq: 2 });

    const answerTag = newLinkTag(2_000);
    const answerer = stateWith(
      { type: "answer", sdp: "a" },
      { localTag: answerTag, remoteTag: tag, remoteSeq: 2 },
    );
    expect(localAnswerPayload(answerer)).toEqual({
      type: "answer",
      sdp: "a",
      lid: answerTag,
      re: tag,
      rn: 2,
    });
  });

  it("leave an untagged connection's descriptions as they are", () => {
    const description = { type: "offer" as const, sdp: "o" };
    expect(localOfferPayload(stateWith(description))).toBe(description);
    expect(localAnswerPayload(stateWith(description))).toBe(description);
  });

  it("tag candidates for the wire and strip the tag before addIceCandidate", () => {
    const tag = newLinkTag(1_000);
    const candidate = { candidate: "candidate:1 1 udp 1 10.0.0.1 9 typ host", sdpMid: "0" };
    const tagged = tagCandidate(candidate, tag);
    expect(readLinkTags(tagged).lid).toBe(tag);
    expect(untagCandidate(tagged)).toEqual(candidate);
    expect(tagLocalCandidate(stateWith(null), candidate)).toBe(candidate);
    expect(candidateMatches(tagged, tag)).toBe(true);
    expect(candidateMatches(tagged, newLinkTag(2_000))).toBe(false);
    expect(candidateMatches(tagged, undefined)).toBe(true);
    expect(candidateMatches(candidate, tag)).toBe(true);
  });
});

describe("linkTagClock (#2937)", () => {
  it("counts from the page's start on a clock that never steps back", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    const first = linkTagClock();
    const second = linkTagClock();
    expect(second).toBeGreaterThanOrEqual(first);
    expect(first).toBeGreaterThan(1_600_000_000_000);
    now.mockRestore();
  });
});
