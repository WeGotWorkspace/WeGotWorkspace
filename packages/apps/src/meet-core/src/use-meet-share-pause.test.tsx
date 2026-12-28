/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { meetSharePausesWhenHidden, useMeetSharePause } from "@/meet-core/src/use-meet-share-pause";

let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });

function setVisibility(next: DocumentVisibilityState): void {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

function setup(options: { screenOn?: boolean; pauses?: boolean } = {}) {
  const state = { screenPaused: false };
  const broadcastMediaState = vi.fn();
  const show = vi.fn();
  const props = { screenOn: options.screenOn ?? true };
  const hook = renderHook(
    ({ screenOn }: { screenOn: boolean }) =>
      useMeetSharePause({
        room: {
          status: "in-call",
          screenOn,
          screenPaused: state.screenPaused,
          setScreenPaused: (value) => {
            state.screenPaused = typeof value === "function" ? value(state.screenPaused) : value;
          },
        },
        broadcastMediaState,
        toast: { show },
        pausesWhenHidden: () => options.pauses ?? true,
      }),
    { initialProps: props },
  );
  return { hook, state, broadcastMediaState, show };
}

describe("useMeetSharePause (#2938)", () => {
  afterEach(() => {
    visibility = "visible";
  });

  it("pauses the share while the page is hidden and tells every peer", () => {
    const { state, broadcastMediaState, show } = setup();
    expect(broadcastMediaState).not.toHaveBeenCalled();
    setVisibility("hidden");
    expect(state.screenPaused).toBe(true);
    expect(broadcastMediaState).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
  });

  it("clears it when the sharer comes back, and tells them what the others saw", () => {
    const { state, broadcastMediaState, show } = setup();
    setVisibility("hidden");
    setVisibility("visible");
    expect(state.screenPaused).toBe(false);
    expect(broadcastMediaState).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenCalledWith(meetLabels.sharePausedForSharer, expect.anything());
  });

  it("stopping the share while hidden clears the pause", () => {
    const { hook, state, broadcastMediaState } = setup();
    setVisibility("hidden");
    hook.rerender({ screenOn: false });
    expect(state.screenPaused).toBe(false);
    // Stopping the share announces its own media state; the pause adds no frame.
    expect(broadcastMediaState).toHaveBeenCalledTimes(1);
  });

  it("keeps a still-hidden pause when the hook unmounts", () => {
    const { hook, state, broadcastMediaState } = setup();
    setVisibility("hidden");
    hook.unmount();
    expect(state.screenPaused).toBe(true);
    expect(broadcastMediaState).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a device that keeps capturing a hidden page, or without a share", () => {
    for (const options of [{ pauses: false }, { screenOn: false }]) {
      const { state, broadcastMediaState, hook } = setup(options);
      setVisibility("hidden");
      setVisibility("visible");
      expect(state.screenPaused).toBe(false);
      expect(broadcastMediaState).not.toHaveBeenCalled();
      hook.unmount();
    }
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
