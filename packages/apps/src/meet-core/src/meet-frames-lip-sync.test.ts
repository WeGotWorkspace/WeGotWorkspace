import { describe, expect, it } from "vitest";
import type { FramesAudioReceiver } from "@/lib/rtc/frames/frames-audio-sync";
import { parseFramesControl } from "@/lib/rtc/frames/frames-control";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";
import { MeetFramesLipSync, type MeetLipSyncVideo } from "@/meet-core/src/meet-frames-lip-sync";

/** An audio receiver whose jitter buffer holds `ms` per emitted sample. */
function audioReceiver(ms: number): FramesAudioReceiver & { emitted: number } {
  const receiver = {
    emitted: 0,
    jitterBufferTarget: null as number | null,
    getStats: async () => {
      receiver.emitted += 48_000;
      const entries = [
        {
          type: "inbound-rtp",
          kind: "audio",
          jitterBufferDelay: (receiver.emitted * ms) / 1000,
          jitterBufferEmittedCount: receiver.emitted,
        },
      ];
      return { forEach: (fn: (entry: unknown) => void) => entries.forEach(fn) } as RTCStatsReport;
    },
  };
  return receiver;
}

function video(report: Partial<FramesSyncReport> | null = null) {
  const syncs: Array<[number | null, number | null]> = [];
  const stream: MeetLipSyncVideo = {
    setSync: (offset, audio) => syncs.push([offset, audio]),
    syncReport: report as FramesSyncReport | null,
  };
  return { stream, syncs };
}

function setup(receiver: FramesAudioReceiver | null) {
  let now = 1_000_000;
  let linkOpen = true;
  const sent: Array<{ to: string; text: string }> = [];
  const sync = new MeetFramesLipSync({
    wallNow: () => now,
    sendControl: (to, text) => {
      if (!linkOpen) return false;
      sent.push({ to, text });
      return true;
    },
    audioReceiver: () => receiver,
    extraMs: () => 0,
  });
  return {
    sync,
    sent,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
    setLinkOpen: (open: boolean) => {
      linkOpen = open;
    },
  };
}

describe("MeetFramesLipSync", () => {
  it("pings each tracked sender once per interval and takes only answers to its pings", () => {
    const fake = setup(null);
    fake.sync.track("s");
    fake.sync.ping();
    fake.sync.ping();
    expect(fake.sent).toHaveLength(1);
    const ping = parseFramesControl(fake.sent[0]?.text);
    expect(ping).toMatchObject({ t: "ping" });
    fake.sync.pong("s", 42, 99);
    expect(fake.sync.report("s", null)?.offset).toBeNull();
    fake.advance(20);
    fake.sync.pong("s", (ping as { a: number }).a, fake.now() + 300);
    expect(fake.sync.report("s", null)).toMatchObject({ offset: 310, rtt: 20 });
  });

  it("tries a ping again on the next tick when the link was not open yet", () => {
    const fake = setup(null);
    fake.sync.track("s");
    fake.setLinkOpen(false);
    fake.sync.ping();
    expect(fake.sent).toHaveLength(0);
    fake.setLinkOpen(true);
    fake.advance(50);
    fake.sync.ping();
    expect(fake.sent).toHaveLength(1);
  });

  it("hands offset and audio delay to the decoder and holds audio back to the video delay", async () => {
    const receiver = audioReceiver(40);
    const fake = setup(receiver);
    fake.sync.track("s");
    const { stream, syncs } = video({ video: 400 });
    await fake.sync.poll(() => stream);
    await fake.sync.poll(() => stream);
    expect(syncs.at(-1)?.[1]).toBeGreaterThan(0);
    expect(receiver.jitterBufferTarget).toBeGreaterThan(40);
    expect(fake.sync.report("s", stream)?.held).toBe(receiver.jitterBufferTarget);
    // Untracked: audio goes back to the browser's own buffer.
    fake.sync.untrack("s");
    expect(receiver.jitterBufferTarget).toBeNull();
    expect(fake.sync.report("s", stream)).toBeNull();
  });

  it("skips a sender without a decoder", async () => {
    const fake = setup(audioReceiver(40));
    fake.sync.track("s");
    const { stream, syncs } = video();
    await fake.sync.poll(() => null);
    expect(syncs).toEqual([]);
    await fake.sync.poll(() => stream);
    expect(syncs).toHaveLength(1);
  });
});
