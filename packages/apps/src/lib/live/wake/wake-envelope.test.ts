import { describe, expect, it } from "vitest";
import { parsePresenceEnvelope } from "@/presence-core/src/presence-envelope";
import { parseWakeEnvelope, wakeEnvelope } from "./wake-envelope";

describe("wake envelope", () => {
  it("is exactly v and kind", () => {
    expect(wakeEnvelope()).toEqual({ v: 1, kind: "check-now" });
    expect(Object.keys(wakeEnvelope()).sort()).toEqual(["kind", "v"]);
  });

  it("drops every other field a peer adds", () => {
    const forged = {
      v: 1,
      kind: "check-now",
      room: "projects.p1",
      collection: "nb-1",
      ids: ["t-1"],
      title: "Salaries",
      path: "/Team/secret.docx",
      count: 3,
      username: "mia",
    };
    expect(parseWakeEnvelope(forged)).toEqual({ v: 1, kind: "check-now" });
    // The presence mesh parses the wire through the same shape.
    expect(parsePresenceEnvelope(JSON.stringify(forged))).toEqual({ v: 1, kind: "check-now" });
  });

  it("refuses another version or kind", () => {
    expect(parseWakeEnvelope({ v: 2, kind: "check-now" })).toBeNull();
    expect(parseWakeEnvelope({ v: 1, kind: "check-later" })).toBeNull();
    expect(parseWakeEnvelope(null)).toBeNull();
    expect(parseWakeEnvelope("check-now")).toBeNull();
  });
});
