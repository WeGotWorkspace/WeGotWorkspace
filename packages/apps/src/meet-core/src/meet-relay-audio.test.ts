import { describe, expect, it } from "vitest";
import {
  AUDIO_RESERVE_TUNING,
  MeetAudioSendMeter,
  videoBudgetBps,
} from "@/meet-core/src/meet-relay-audio";

const pc = () => ({}) as RTCPeerConnection;
type Reading = { bytes: number; at: number } | null;

describe("MeetAudioSendMeter (#2839)", () => {
  it("counts one Opus stream per link until a reading shows, only with the mic on", async () => {
    const meter = new MeetAudioSendMeter();
    const links = [pc(), pc(), pc()];
    await meter.sample(links, true, async () => null);
    expect(meter.reserveBps()).toBe(3 * AUDIO_RESERVE_TUNING.opusBps);
    await meter.sample(links, false, async () => null);
    expect(meter.reserveBps()).toBe(0);
  });

  it("measures each link's audio over the reports' own timestamps", async () => {
    const meter = new MeetAudioSendMeter();
    const a = pc();
    const b = pc();
    const readings = new Map<RTCPeerConnection, Reading>([
      [a, { bytes: 0, at: 0 }],
      [b, { bytes: 0, at: 0 }],
    ]);
    const read = async (link: RTCPeerConnection) => readings.get(link) ?? null;
    await meter.sample([a, b], true, read);
    // Tonight's iPhone sent ~215 kbps of audio to 9 peers, ~24 kbps a link. A
    // shared report that is older than the tick is timed by its own stamp:
    // 15 kB over 5 s is 24 kbps, whenever the tick read it.
    readings.set(a, { bytes: 15_000, at: 5000 });
    readings.set(b, { bytes: 5_000, at: 2500 });
    await meter.sample([a, b], true, read);
    expect(meter.reserveBps()).toBe(24_000 + 16_000);
    // The same report again keeps the last rate instead of reading as silence.
    await meter.sample([a, b], true, read);
    expect(meter.reserveBps()).toBe(24_000 + 16_000);
    // A new link has no rate yet: it counts as one Opus stream.
    const c = pc();
    readings.set(c, { bytes: 100, at: 5000 });
    await meter.sample([a, b, c], true, read);
    expect(meter.reserveBps()).toBe(24_000 + 16_000 + AUDIO_RESERVE_TUNING.opusBps);
  });

  it("treats a failing or reset counter as unmeasured", async () => {
    const meter = new MeetAudioSendMeter();
    const a = pc();
    let reading: Reading = { bytes: 10_000, at: 0 };
    let failing = false;
    const read = async () => {
      if (failing) throw new Error("stats gone");
      return reading;
    };
    await meter.sample([a], true, read);
    reading = { bytes: 1_000, at: 1000 };
    await meter.sample([a], true, read);
    expect(meter.reserveBps()).toBe(AUDIO_RESERVE_TUNING.opusBps);
    failing = true;
    await meter.sample([a], false, read);
    expect(meter.reserveBps()).toBe(0);
  });

  it("leaves the video budget at zero or null, never negative", () => {
    expect(videoBudgetBps(1_700_000, 216_000)).toBe(1_484_000);
    expect(videoBudgetBps(100_000, 216_000)).toBe(0);
    expect(videoBudgetBps(null, 216_000)).toBeNull();
  });
});
