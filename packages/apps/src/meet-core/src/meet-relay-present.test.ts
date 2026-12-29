import { describe, expect, it, vi } from "vitest";
import { MEET_NO_TURN_ADMIN_HINT } from "@/meet-core/src/meet-relay-copy";
import {
  applyMeetRelayPresentation,
  presentMeetRelayOutcome,
} from "@/meet-core/src/meet-relay-present";

const unavailable = "relay_unavailable" as const;

describe("presentMeetRelayOutcome", () => {
  it("toasts only when the join-time pre-check found this tab's own network blocked", () => {
    const presented = presentMeetRelayOutcome({
      selfId: "self",
      remoteId: "self",
      name: "Guest",
      outcome: unavailable,
    });
    expect(presented.toast).toBe(
      "Your network is blocking direct connections. Try another network, or ask your administrator.",
    );
    expect(presented.tile).toBeNull();
  });

  it("a link to one person that timed out or failed shows only that person's tile", () => {
    const presented = presentMeetRelayOutcome({
      selfId: "self",
      remoteId: "ada",
      name: "Ada",
      outcome: unavailable,
    });
    expect(presented.toast).toBeNull();
    expect(presented.tile).toEqual({ peerId: "ada", message: "Can't connect to Ada" });
  });

  it("an admin also reads where to set up a TURN server, on the toast and the tile", () => {
    const own = presentMeetRelayOutcome({
      selfId: "self",
      remoteId: "self",
      name: "Admin",
      outcome: unavailable,
      admin: true,
    });
    expect(own.toast).toBe(
      `Your network is blocking direct connections. ${MEET_NO_TURN_ADMIN_HINT}`,
    );
    expect(own.toast).not.toContain("ask your administrator");
    const peer = presentMeetRelayOutcome({
      selfId: "self",
      remoteId: "ada",
      name: "Ada",
      outcome: unavailable,
      admin: true,
    });
    expect(peer.toast).toBeNull();
    expect(peer.tile?.message).toBe(`Can't connect to Ada. ${MEET_NO_TURN_ADMIN_HINT}`);
  });

  it("says nothing for an issued relay, and nothing before this tab has its own id", () => {
    expect(
      presentMeetRelayOutcome({ selfId: "self", remoteId: "ada", name: "Ada", outcome: "issued" }),
    ).toEqual({ toast: null, tile: null });
    expect(
      presentMeetRelayOutcome({ selfId: null, remoteId: "ada", name: "Ada", outcome: unavailable }),
    ).toEqual({ toast: null, tile: null });
  });
});

describe("applyMeetRelayPresentation", () => {
  it("warns with the toast and adds the tile line for one peer", () => {
    const toast = { show: vi.fn() };
    let tiles: Record<string, string> = { a: "old" };
    const setTiles = (update: (current: Record<string, string>) => Record<string, string>) => {
      tiles = update(tiles);
    };
    applyMeetRelayPresentation({ toast: "net", tile: null }, toast, setTiles);
    expect(toast.show).toHaveBeenCalledWith("net", { severity: "warning" });
    applyMeetRelayPresentation(
      { toast: null, tile: { peerId: "b", message: "hi" } },
      toast,
      setTiles,
    );
    expect(tiles).toEqual({ a: "old", b: "hi" });
    expect(toast.show).toHaveBeenCalledTimes(1);
  });
});
