import { describe, expect, it } from "vitest";

import {
  anchorOf,
  chooseSponsor,
  cyrb53,
  type SponsorChoiceInput,
} from "@/lib/rtc/session/forward-anchor";

const ROOM = "m_room";
const IDS = ["p1", "p2", "p3", "p4", "p5", "p6"];

function input(over: Partial<SponsorChoiceInput> & { me: string; to: string }): SponsorChoiceInput {
  return {
    room: ROOM,
    ids: IDS,
    eligible: () => true,
    open: () => false,
    connecting: () => false,
    connected: () => false,
    ...over,
  };
}

describe("forward-anchor (#2546)", () => {
  it("hashes deterministically", () => {
    expect(cyrb53("abc")).toBe(cyrb53("abc"));
    expect(cyrb53("abc")).not.toBe(cyrb53("abd"));
  });

  it("every client computes the same anchor, never the peer itself", () => {
    for (const id of IDS) {
      const a = anchorOf(ROOM, id, IDS);
      expect(a).not.toBe(id);
      expect(anchorOf(ROOM, id, [...IDS].reverse())).toBe(a);
    }
    expect(anchorOf(ROOM, "p1", ["p1"])).toBeNull();
  });

  it("spreads anchors over peers", () => {
    const ids = Array.from({ length: 40 }, (_, i) => `peer${i}`);
    const anchors = new Set(ids.map((id) => anchorOf(ROOM, id, ids)));
    expect(anchors.size).toBeGreaterThan(10);
  });

  it("does not route a connected pair through a sponsor", () => {
    const me = "p1";
    const to = IDS.find(
      (id) => id !== me && anchorOf(ROOM, id, IDS) !== me && anchorOf(ROOM, me, IDS) !== id,
    )!;
    const all = input({ me, to, open: () => true });
    expect(chooseSponsor(all).kind).toBe("sponsor");
    expect(chooseSponsor({ ...all, connected: (id) => id === to })).toEqual({ kind: "http" });
  });

  it("uses PHP for the anchor pair and for peers without fwd", () => {
    const me = "p1";
    const anchor = anchorOf(ROOM, me, IDS)!;
    expect(chooseSponsor(input({ me, to: anchor, open: () => true }))).toEqual({ kind: "http" });
    const other = IDS.find((id) => id !== me && id !== anchor && anchorOf(ROOM, id, IDS) !== me)!;
    expect(
      chooseSponsor(input({ me, to: other, open: () => true, eligible: (id) => id !== other })),
    ).toEqual({ kind: "http" });
    expect(
      chooseSponsor(input({ me, to: other, open: () => true, eligible: (id) => id !== me })),
    ).toEqual({ kind: "http" });
  });

  it("prefers the receiver's anchor, then this tab's anchor", () => {
    const me = "p1";
    for (const to of IDS) {
      if (to === me) continue;
      const anchorTo = anchorOf(ROOM, to, IDS)!;
      const anchorMe = anchorOf(ROOM, me, IDS)!;
      if (anchorTo === me || anchorMe === to) continue;
      expect(chooseSponsor(input({ me, to, open: () => true }))).toEqual({
        kind: "sponsor",
        via: anchorTo,
      });
      if (anchorMe !== anchorTo) {
        expect(chooseSponsor(input({ me, to, open: (id) => id === anchorMe }))).toEqual({
          kind: "sponsor",
          via: anchorMe,
        });
      }
    }
  });

  it("tries any remaining open eligible peer before PHP, the same one for every sender", () => {
    const to = "p6";
    // Open channels exclude both anchors: a rebuild whose anchors are among the stuck links.
    for (const me of ["p1", "p2"]) {
      const anchorTo = anchorOf(ROOM, to, IDS);
      const anchorMe = anchorOf(ROOM, me, IDS);
      if (anchorTo === me || anchorMe === to) continue;
      const kept = IDS.filter((id) => id !== me && id !== to && id !== anchorTo && id !== anchorMe);
      const choice = chooseSponsor(input({ me, to, open: (id) => kept.includes(id) }));
      expect(choice).toEqual({ kind: "sponsor", via: anchorOf(ROOM, to, kept) });
    }
  });

  it("sends a rebuild of the anchor pair through another open peer", () => {
    const me = "p1";
    const anchorMe = anchorOf(ROOM, me, IDS)!;
    const open = (id: string) => id !== anchorMe;
    expect(chooseSponsor(input({ me, to: anchorMe, open }))).toEqual({ kind: "http" });
    const rebuilt = chooseSponsor(input({ me, to: anchorMe, open, rebuild: true }));
    expect(rebuilt.kind).toBe("sponsor");
    expect(rebuilt).not.toEqual({ kind: "sponsor", via: anchorMe });
    expect(rebuilt).not.toEqual({ kind: "sponsor", via: me });
    const lonely = chooseSponsor(input({ me, to: anchorMe, open: () => false, rebuild: true }));
    expect(lonely).toEqual({ kind: "http" });
    const ineligible = input({
      me,
      to: anchorMe,
      open,
      rebuild: true,
      eligible: (id) => id !== anchorMe,
    });
    expect(chooseSponsor(ineligible)).toEqual({ kind: "http" });
  });

  it("holds while this tab's anchor connects and nothing is open, else PHP", () => {
    const me = "p1";
    const anchorMe = anchorOf(ROOM, me, IDS)!;
    const to = IDS.find((id) => id !== me && id !== anchorMe && anchorOf(ROOM, id, IDS) !== me)!;
    expect(chooseSponsor(input({ me, to, connecting: (id) => id === anchorMe }))).toEqual({
      kind: "hold",
      via: anchorMe,
    });
    expect(chooseSponsor(input({ me, to }))).toEqual({ kind: "http" });
  });
});
