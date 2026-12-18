import { describe, expect, it } from "vitest";
import {
  AUDIO_RESERVE_TUNING,
  MeetAudioSendMeter,
  videoBudgetBps,
} from "@/meet-core/src/meet-relay-audio";

const pc = () => ({}) as RTCPeerConnection;

describe("MeetAudioSendMeter (#2839)", () => {
  it("counts one Opus stream per link until a reading shows, only with the mic on", async () => {
    const meter = new MeetAudioSendMeter();
    const links = [pc(), pc(), pc()];
    await meter.sample(links, 0, true, async () => null);
    expect(meter.reserveBps()).toBe(3 * AUDIO_RESERVE_TUNING.opusBps);
    await meter.sample(links, 1000, false, async () => null);
    expect(meter.reserveBps()).toBe(0);
  });

  it("measures each link's audio from its bytes sent", async () => {
    const meter = new MeetAudioSendMeter();
    const a = pc();
    const b = pc();
    const bytes = new Map([
      [a, 0],
      [b, 0],
    ]);
    const read = async (link: RTCPeerConnection) => bytes.get(link) ?? null;
    await meter.sample([a, b], 0, true, read);
    // Tonight's iPhone: ~219 kbps to 9 peers is ~24 kbps a link; here 32 and 8 kbps.
    bytes.set(a, 20_000);
    bytes.set(b, 5_000);
    await meter.sample([a, b], 5000, true, read);
    expect(meter.reserveBps()).toBe(32_000 + 8_000);
    // A new link has no reading yet: it counts as one Opus stream.
    const c = pc();
    bytes.set(c, 100);
    await meter.sample([a, b, c], 10_000, true, read);
    expect(meter.reserveBps()).toBe(0 + 0 + AUDIO_RESERVE_TUNING.opusBps);
  });

  it("treats a failing or reset counter as unmeasured", async () => {
    const meter = new MeetAudioSendMeter();
    const a = pc();
    let value = 10_000;
    let failing = false;
    const read = async () => {
      if (failing) throw new Error("stats gone");
      return value;
    };
    await meter.sample([a], 0, true, read);
    value = 1_000;
    await meter.sample([a], 1000, true, read);
    expect(meter.reserveBps()).toBe(AUDIO_RESERVE_TUNING.opusBps);
    failing = true;
    await meter.sample([a], 2000, false, read);
    expect(meter.reserveBps()).toBe(0);
  });

  it("leaves the video budget at zero or null, never negative", () => {
    expect(videoBudgetBps(1_700_000, 216_000)).toBe(1_484_000);
    expect(videoBudgetBps(100_000, 216_000)).toBe(0);
    expect(videoBudgetBps(null, 216_000)).toBeNull();
  });
});
