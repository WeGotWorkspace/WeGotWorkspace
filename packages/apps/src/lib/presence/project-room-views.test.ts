/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  localStorage.clear();
  vi.resetModules();
  vi.useRealTimers();
});

describe("open channels per tab", () => {
  it("keeps another tab's entry when this tab writes or releases", async () => {
    const views = await import("./project-room-views");
    localStorage.setItem(
      `${views.OPEN_CHANNELS_STORAGE_KEY}.other`,
      JSON.stringify({ channel: "chan-other", at: Date.now() }),
    );

    const release = views.holdOpenChannel("chan-own");
    expect(views.readOpenChannelIds()).toEqual(new Set(["chan-other", "chan-own"]));

    release();
    expect(views.readOpenChannelIds()).toEqual(new Set(["chan-other"]));
  });

  it("ignores an entry not refreshed for a while", async () => {
    const views = await import("./project-room-views");
    localStorage.setItem(
      `${views.OPEN_CHANNELS_STORAGE_KEY}.crashed`,
      JSON.stringify({ channel: "chan-old", at: Date.now() - 200_000 }),
    );
    expect(views.readOpenChannelIds().size).toBe(0);
  });
});
