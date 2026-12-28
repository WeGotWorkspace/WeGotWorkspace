import { describe, expect, it } from "vitest";
import { piggybackPoll } from "@/lib/rtc/session/send-piggyback";

describe("piggybackPoll", () => {
  it("reads the mailbox a send answers, without an ok field", () => {
    expect(
      piggybackPoll({ peers: [{ id: "p2", name: "Bob" }], messages: [], rosterSig: "sig" }),
    ).toEqual({ peers: [{ id: "p2", name: "Bob" }], messages: [], rosterSig: "sig" });
  });

  it("ignores an answer without a mailbox", () => {
    expect(piggybackPoll({})).toBeNull();
    expect(piggybackPoll(undefined)).toBeNull();
  });
});
