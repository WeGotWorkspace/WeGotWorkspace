import { describe, expect, it, vi } from "vitest";
import { WakeRelay } from "./wake-relay";

function relay(opts: { teamMembers?: string[]; teamRoom?: string | null } = {}) {
  const sendWake = vi.fn();
  const members = new Set(opts.teamMembers ?? ["mia", "max"]);
  const teamRoomOf = vi.fn((room: string) =>
    room === "projects.p1" ? (opts.teamRoom === undefined ? "groups.studio" : opts.teamRoom) : null,
  );
  const r = new WakeRelay({
    teamRoomOf,
    hasPeerInRoom: (room, username) => room === "groups.studio" && members.has(username),
    sendWake,
  });
  return { r, sendWake };
}

describe("WakeRelay", () => {
  it("forwards a collaborator's Project-room wake once to the Team room", () => {
    const { r, sendWake } = relay();
    expect(r.onInbound({ room: "projects.p1", sender: "carol" })).toBe("groups.studio");
    expect(sendWake).toHaveBeenCalledTimes(1);
    expect(sendWake).toHaveBeenCalledWith("groups.studio");
  });

  it("does not forward a member's wake: the member woke the Team room already", () => {
    const { r, sendWake } = relay();
    expect(r.onInbound({ room: "projects.p1", sender: "max" })).toBeNull();
    expect(sendWake).not.toHaveBeenCalled();
  });

  it("never forwards a Team-room wake, so a relayed wake is never relayed again", () => {
    const { r, sendWake } = relay();
    expect(r.onInbound({ room: "groups.studio", sender: "carol" })).toBeNull();
    expect(r.onInbound({ room: "groups.studio", sender: "mia" })).toBeNull();
    expect(sendWake).not.toHaveBeenCalled();
  });

  it("does nothing without the Team room (a collaborator's own tab) or without a room", () => {
    const { r, sendWake } = relay({ teamRoom: null });
    expect(r.onInbound({ room: "projects.p1", sender: "carol" })).toBeNull();
    expect(r.onInbound({ room: null, sender: "carol" })).toBeNull();
    expect(r.onInbound({ room: "f_doc", sender: "carol" })).toBeNull();
    expect(sendWake).not.toHaveBeenCalled();
  });
});
