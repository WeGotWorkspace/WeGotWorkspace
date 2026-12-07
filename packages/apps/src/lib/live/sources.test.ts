import { describe, expect, it } from "vitest";
import { LIVE_SOURCES } from "./sources";

describe("LIVE_SOURCES", () => {
  it("keeps the backup cadences and tolerances the Epic decided", () => {
    expect(LIVE_SOURCES.Notes.backup.intervalMs).toBe(10_000);
    expect(LIVE_SOURCES.Calendar.backup.intervalMs).toBe(10_000);
    expect(LIVE_SOURCES.Contacts.backup.intervalMs).toBe(10_000);
    expect(LIVE_SOURCES.MeetChat.backup.intervalMs).toBe(4_000);
    for (const source of Object.values(LIVE_SOURCES)) {
      expect(source.toleranceSec).toBe(30);
      expect(source.pushTypes.length).toBeGreaterThan(0);
    }
  });
});
