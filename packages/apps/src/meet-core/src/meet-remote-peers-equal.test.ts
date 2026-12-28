import { describe, expect, it } from "vitest";
import type { MeetRemotePeer } from "@/meet-core/src/meet-call-types";
import { sameMeetRemotePeers } from "@/meet-core/src/meet-remote-peers-equal";

const stream = {} as MediaStream;
const peer = (overrides: Partial<MeetRemotePeer> = {}): MeetRemotePeer => ({
  id: "a",
  name: "Ann",
  stream,
  connectionState: "connected",
  remoteMedia: { camera: true, mic: true },
  disclosedMedia: { camera: true, mic: false },
  ...overrides,
});

describe("sameMeetRemotePeers", () => {
  it("treats a rebuilt list with the same content as equal", () => {
    expect(sameMeetRemotePeers([peer()], [peer()])).toBe(true);
    expect(sameMeetRemotePeers([], [])).toBe(true);
  });

  it("sees every field that the call UI shows", () => {
    expect(sameMeetRemotePeers([peer()], [peer({ name: "Bo" })])).toBe(false);
    expect(sameMeetRemotePeers([peer()], [peer({ stream: {} as MediaStream })])).toBe(false);
    expect(sameMeetRemotePeers([peer()], [peer({ connectionState: "failed" })])).toBe(false);
    expect(sameMeetRemotePeers([peer()], [peer({ remoteMedia: null })])).toBe(false);
    expect(
      sameMeetRemotePeers([peer()], [peer({ disclosedMedia: { camera: true, mic: true } })]),
    ).toBe(false);
    expect(
      sameMeetRemotePeers(
        [peer()],
        [peer({ disclosedMedia: { camera: true, mic: false, screen: true } })],
      ),
    ).toBe(false);
  });

  it("sees a pause flip on the disclosed share, and treats absent as not paused", () => {
    const sharing = { camera: true, mic: false, screen: true };
    expect(
      sameMeetRemotePeers(
        [peer({ disclosedMedia: sharing })],
        [peer({ disclosedMedia: { ...sharing, screenPaused: true } })],
      ),
    ).toBe(false);
    expect(
      sameMeetRemotePeers(
        [peer({ disclosedMedia: sharing })],
        [peer({ disclosedMedia: { ...sharing, screenPaused: false } })],
      ),
    ).toBe(true);
  });

  it("sees a track added to a shared stream via the stored signature", () => {
    expect(
      sameMeetRemotePeers([peer({ streamSignature: "" })], [peer({ streamSignature: "t1:audio" })]),
    ).toBe(false);
    expect(
      sameMeetRemotePeers(
        [peer({ streamSignature: "t1:audio" })],
        [peer({ streamSignature: "t1:audio" })],
      ),
    ).toBe(true);
  });

  it("sees order and length", () => {
    expect(sameMeetRemotePeers([peer(), peer({ id: "b" })], [peer({ id: "b" }), peer()])).toBe(
      false,
    );
    expect(sameMeetRemotePeers([peer()], [peer(), peer({ id: "b" })])).toBe(false);
  });
});
