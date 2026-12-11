import { describe, expect, it, vi } from "vitest";
import type { FramesLink } from "@/lib/rtc/frames/frames-link";
import type {
  MeetFramesCodecs,
  MeetFramesEncodeStream,
} from "@/meet-core/src/meet-frames-adapters";
import { MEET_FRAMES_STARVE_MS, MeetFramesOwnSender } from "@/meet-core/src/meet-frames-own-sender";

function setup(track: { readyState: string; muted: boolean }) {
  let now = 1_000;
  const linksChanged = vi.fn();
  const stop = vi.fn();
  const encoder: MeetFramesEncodeStream = {
    attach: () => {},
    requestKey: () => {},
    setStep: async () => true,
    setSmall: () => {},
    stop,
  };
  const codecs = {
    openEncoder: () => encoder,
    openSender: () => ({
      current: () => ({ carrier: "frames" }),
      startStep: () => ({}),
      close: () => {},
      setReceivers: () => {},
      onFrame: () => {},
      setSmall: () => {},
      tick: () => {},
    }),
  } as unknown as MeetFramesCodecs;
  const sender = new MeetFramesOwnSender({
    now: () => now,
    myId: () => "me",
    camera: () => track as MediaStreamTrack,
    linksChanged,
    link: () => undefined as FramesLink | undefined,
    dec: () => undefined,
    newFan: () =>
      ({
        tick: () => {},
        ids: () => [],
        clear: () => {},
        push: () => {},
        remove: () => {},
        add: () => {},
        get: () => undefined,
      }) as never,
    storedRungs: () => [0],
  });
  sender.setCodecs(codecs);
  sender.setTargets(["relay"]);
  return {
    sender,
    linksChanged,
    stop,
    advance: (ms: number) => {
      now += ms;
      sender.tick(now);
    },
  };
}

describe("MeetFramesOwnSender starvation", () => {
  it("leaves frames when a live track gets no encoder output for the threshold", () => {
    const t = setup({ readyState: "live", muted: false });
    expect(t.sender.sending().encoding).toBe(true);
    t.advance(MEET_FRAMES_STARVE_MS - 1);
    expect(t.sender.sending().encoding).toBe(true);
    t.linksChanged.mockClear();
    t.advance(1);
    expect(t.sender.sending().encoding).toBe(false);
    expect(t.stop).toHaveBeenCalled();
    expect(t.linksChanged).toHaveBeenCalled();
    expect(t.sender.canSend()).toBe(false);
  });

  it("does not leave frames for a muted track", () => {
    const t = setup({ readyState: "live", muted: true });
    t.advance(MEET_FRAMES_STARVE_MS * 3);
    expect(t.sender.sending().encoding).toBe(true);
    expect(t.sender.canSend()).toBe(true);
  });

  it("does not leave frames for an ended track", () => {
    const t = setup({ readyState: "ended", muted: false });
    t.advance(MEET_FRAMES_STARVE_MS * 3);
    expect(t.sender.sending().encoding).toBe(true);
    expect(t.sender.canSend()).toBe(true);
  });
});
