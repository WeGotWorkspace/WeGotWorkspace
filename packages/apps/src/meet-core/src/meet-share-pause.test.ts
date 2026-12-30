import { describe, expect, it, vi } from "vitest";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { meetSharePauseLabels } from "@/meet-core/src/meet-share-pause-labels";
import {
  applyMeetSharePause,
  meetSharePausesWhenHidden,
  watchMeetSharePause,
} from "@/meet-core/src/meet-share-pause";

function fakeDocument() {
  const target = new EventTarget();
  const doc = {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  };
  const set = (state: DocumentVisibilityState) => {
    doc.visibilityState = state;
    target.dispatchEvent(new Event("visibilitychange"));
  };
  return { doc: doc as unknown as Document, set };
}

function setup(options: { sharing?: boolean; pauses?: boolean } = {}) {
  const { doc, set } = fakeDocument();
  const state = { sharing: options.sharing ?? true };
  const changed = vi.fn();
  const broadcast = vi.fn();
  const stop = watchMeetSharePause({
    sharing: () => state.sharing,
    pausesWhenHidden: () => options.pauses ?? true,
    changed,
    broadcast,
    doc,
  });
  return { set, state, changed, broadcast, stop };
}

describe("watchMeetSharePause (#2938)", () => {
  it("pauses the share while the page is hidden and tells every peer, then resumes", () => {
    const { set, changed, broadcast } = setup();
    set("hidden");
    expect(changed).toHaveBeenLastCalledWith(true);
    expect(broadcast).toHaveBeenCalledTimes(1);
    set("visible");
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it("clears on return even when the share ended while hidden", () => {
    const { set, state, changed } = setup();
    set("hidden");
    state.sharing = false;
    set("visible");
    expect(changed).toHaveBeenLastCalledWith(false);
  });

  it("does nothing without a share, or on a device that keeps capturing a hidden page", () => {
    for (const options of [{ sharing: false }, { pauses: false }]) {
      const { set, changed, broadcast } = setup(options);
      set("hidden");
      set("visible");
      expect(changed).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
    }
  });

  it("stopping the watch (the call ended) sends nothing and listens no more", () => {
    const { set, changed, broadcast, stop } = setup();
    set("hidden");
    stop();
    set("visible");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe("applyMeetSharePause", () => {
  it("keeps the pause, and tells the sharer when they are back", () => {
    const setScreenPaused = vi.fn();
    const show = vi.fn();
    applyMeetSharePause(true, setScreenPaused, { show });
    expect(setScreenPaused).toHaveBeenLastCalledWith(true);
    expect(show).not.toHaveBeenCalled();
    applyMeetSharePause(false, setScreenPaused, { show });
    expect(setScreenPaused).toHaveBeenLastCalledWith(false);
    expect(show).toHaveBeenCalledWith(
      meetLabels.sharePausedForSharer,
      expect.objectContaining({ description: meetSharePauseLabels.why }),
    );
  });

  it("posts the pause and the resume as HTTP media after storing it", () => {
    const order: string[] = [];
    const setScreenPaused = (paused: boolean) => order.push(`store:${paused}`);
    const announce = () => order.push("announce");
    applyMeetSharePause(true, setScreenPaused, { show: vi.fn() }, announce);
    applyMeetSharePause(false, setScreenPaused, { show: vi.fn() }, announce);
    expect(order).toEqual(["store:true", "announce", "store:false", "announce"]);
  });
});

describe("meetSharePausesWhenHidden", () => {
  const media = (matches: boolean) => ({ matchMedia: () => ({ matches }) }) as unknown as Window;

  it("is true on a touch device without hover, false on a desktop", () => {
    expect(meetSharePausesWhenHidden(media(true))).toBe(true);
    expect(meetSharePausesWhenHidden(media(false))).toBe(false);
    expect(meetSharePausesWhenHidden(undefined)).toBe(false);
  });
});
