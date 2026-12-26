import { describe, expect, it } from "vitest";
import { LIVE_ADAPTER_SOURCES, LIVE_SOURCES, LIVE_WAKE_COVERAGE } from "./sources";

describe("LIVE_SOURCES", () => {
  it("keeps the backup cadences the Epic decided", () => {
    expect(LIVE_ADAPTER_SOURCES.Notes.backup.intervalMs).toBe(10_000);
    expect(LIVE_ADAPTER_SOURCES.Calendar.backup.intervalMs).toBe(10_000);
    expect(LIVE_ADAPTER_SOURCES.Contacts.backup.intervalMs).toBe(10_000);
    expect(LIVE_ADAPTER_SOURCES.MeetChat.backup.intervalMs).toBe(4_000);
  });

  it("declares push types for every source and the coalescing gap of threads", () => {
    for (const source of Object.values(LIVE_SOURCES)) {
      expect(source.pushTypes.length).toBeGreaterThan(0);
    }
    expect(LIVE_SOURCES.ThreadEntry.coalesce.minGapMs).toBe(2_000);
  });

  it("covers every UI write with a wake, so the bell may use its slow class (#2984)", () => {
    expect(LIVE_WAKE_COVERAGE).toBe("all-ui-writes");
  });
});
