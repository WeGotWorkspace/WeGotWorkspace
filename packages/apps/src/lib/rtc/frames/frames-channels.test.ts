import { describe, expect, it, vi } from "vitest";
import { FRAMES_CHANNELS, FramesLinkSetup } from "@/lib/rtc/frames/frames-channels";
import {
  MEET_DATA_CHANNEL_ID,
  MEET_UNRELIABLE_DATA_CHANNEL_ID,
} from "@/lib/rtc/session/meet-data-channel";
import { parseMeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";

function fakePc() {
  const channels: { label: string; init: RTCDataChannelInit; channel: RTCDataChannel }[] = [];
  const createDataChannel = vi.fn((label: string, init: RTCDataChannelInit = {}) => {
    const channel = { label, binaryType: "blob", close: vi.fn() } as unknown as RTCDataChannel;
    channels.push({ label, init, channel });
    return channel;
  });
  return { pc: { createDataChannel }, channels, createDataChannel };
}

function setup(enabled: boolean) {
  const { pc, channels, createDataChannel } = fakePc();
  const sent: string[] = [];
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const link = new FramesLinkSetup({
    enabled,
    pc,
    sendMeet: (text) => sent.push(text),
    onOpen,
    onClose,
  });
  return { link, sent, onOpen, onClose, channels, createDataChannel };
}

describe("FRAMES_CHANNELS", () => {
  it("uses the reserved unreliable id 2 for deltas, and never the meet channel's id", () => {
    expect(FRAMES_CHANNELS.delta).toEqual({
      label: "vdelta",
      init: {
        negotiated: true,
        id: MEET_UNRELIABLE_DATA_CHANNEL_ID,
        ordered: false,
        maxRetransmits: 0,
      },
    });
    expect(FRAMES_CHANNELS.key).toEqual({
      label: "vkey",
      init: { negotiated: true, id: 3, ordered: true },
    });
    expect(FRAMES_CHANNELS.control).toEqual({
      label: "vctl",
      init: { negotiated: true, id: 4, ordered: true },
    });
    const ids = Object.values(FRAMES_CHANNELS).map((spec) => spec.init.id);
    expect(ids).not.toContain(MEET_DATA_CHANNEL_ID);
  });
});

describe("FramesLinkSetup", () => {
  it("opens the three channels only after both sides sent frames-cap with ok", () => {
    const { link, sent, onOpen, channels } = setup(true);
    link.handleCap({ ok: true, dec: [0, 1] });
    expect(channels).toHaveLength(0);
    link.announce({ ok: true, dec: [0] });
    expect(sent.map((text) => parseMeetFramesCap(text))).toEqual([{ ok: true, dec: [0] }]);
    expect(channels.map((c) => [c.label, c.init])).toEqual([
      ["vdelta", FRAMES_CHANNELS.delta.init],
      ["vkey", FRAMES_CHANNELS.key.init],
      ["vctl", FRAMES_CHANNELS.control.init],
    ]);
    expect(channels.every((c) => c.channel.binaryType === "arraybuffer")).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(link.remoteCap).toEqual({ ok: true, dec: [0, 1] });

    // A repeated cap opens nothing more.
    link.handleCap({ ok: true, dec: [0] });
    link.announce({ ok: true, dec: [0] });
    expect(channels).toHaveLength(3);
  });

  it("opens nothing while either side says ok: false", () => {
    const local = setup(true);
    local.link.announce({ ok: false, dec: [0] });
    local.link.handleCap({ ok: true, dec: [0] });
    expect(local.channels).toHaveLength(0);

    const remote = setup(true);
    remote.link.announce({ ok: true, dec: [0] });
    remote.link.handleCap({ ok: false, dec: [] });
    expect(remote.channels).toHaveLength(0);
    expect(remote.link.remoteCap).toBeNull();
  });

  it("with an old client on the other side, sends its cap but opens nothing", () => {
    const { link, sent, channels } = setup(true);
    link.announce({ ok: true, dec: [0] });
    expect(sent).toHaveLength(1);
    expect(channels).toHaveLength(0);
  });

  it("where frames are off, sends no frames-cap, acts on none and opens nothing", () => {
    const { link, sent, onOpen, createDataChannel } = setup(false);
    link.announce({ ok: true, dec: [0, 1] });
    link.handleCap({ ok: true, dec: [0, 1] });
    expect(sent).toHaveLength(0);
    expect(createDataChannel).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(link.remoteCap).toBeNull();
  });

  it("closes the channels when a side turns frames off, and on close", () => {
    const { link, channels, onClose } = setup(true);
    link.announce({ ok: true, dec: [0] });
    link.handleCap({ ok: true, dec: [0] });
    link.handleCap({ ok: false, dec: [] });
    expect(channels.every((c) => vi.mocked(c.channel.close).mock.calls.length === 1)).toBe(true);
    expect(link.channels).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);

    link.handleCap({ ok: true, dec: [0] });
    expect(channels).toHaveLength(6);
    link.close();
    expect(link.channels).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("stays on direct video when a channel cannot be created", () => {
    const { link, channels, onOpen, createDataChannel } = setup(true);
    createDataChannel.mockImplementationOnce((label: string, init: RTCDataChannelInit = {}) => {
      const channel = { label, binaryType: "blob", close: vi.fn() } as unknown as RTCDataChannel;
      channels.push({ label, init, channel });
      return channel;
    });
    createDataChannel.mockImplementationOnce(() => {
      throw new DOMException("id in use", "OperationError");
    });
    link.announce({ ok: true, dec: [0] });
    link.handleCap({ ok: true, dec: [0] });
    expect(onOpen).not.toHaveBeenCalled();
    expect(link.channels).toBeNull();
    expect(vi.mocked(channels[0]?.channel.close)).toHaveBeenCalled();
  });
});
