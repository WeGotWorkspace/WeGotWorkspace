import { describe, expect, it } from "vitest";
import { RtcDecodeHealth } from "@/lib/rtc/decode-health";

describe("RtcDecodeHealth", () => {
  it("sums what each source added since the last read", () => {
    const health = new RtcDecodeHealth();
    health.note("a", { decoded: 100, dropped: 2 });
    health.note("b", { decoded: 50, dropped: 0, queue: 3 });
    expect(health.take()).toEqual({ decoded: 150, dropped: 2, queueMax: 3 });
    health.note("a", { decoded: 130, dropped: 5 });
    health.note("b", { decoded: 60, dropped: 1, queue: 1 });
    expect(health.take()).toEqual({ decoded: 40, dropped: 4, queueMax: 1 });
    expect(health.take()).toEqual({ decoded: 0, dropped: 0, queueMax: 0 });
  });

  it("starts a source over when its totals go down or it was forgotten", () => {
    const health = new RtcDecodeHealth();
    health.note("a", { decoded: 100, dropped: 10 });
    health.take();
    // A new connection counts from zero again.
    health.note("a", { decoded: 20, dropped: 1 });
    expect(health.take()).toEqual({ decoded: 20, dropped: 1, queueMax: 0 });
    health.forget("a");
    health.note("a", { decoded: 30, dropped: 2 });
    expect(health.take()).toEqual({ decoded: 30, dropped: 2, queueMax: 0 });
  });
});
