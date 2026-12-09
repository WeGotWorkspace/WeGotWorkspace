// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPrintFrame,
  createPrintSlot,
  NO_FRAME_DOCUMENT,
  PRINT_FRAME_LIFETIME_MS,
  settleFrame,
  type BuildPrintFrame,
} from "./print-frame";

describe("print frame helper", () => {
  let printSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    printSpy = vi.fn();
    const original = Object.getOwnPropertyDescriptor(
      window.HTMLIFrameElement.prototype,
      "contentWindow",
    )!;
    vi.spyOn(window.HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(
      function (this: HTMLIFrameElement) {
        const w = original.get!.call(this) as Window | null;
        if (w) (w as unknown as { print: unknown }).print = printSpy;
        return w;
      },
    );
    vi.spyOn(window, "print").mockImplementation(() => {});
  });

  afterEach(async () => {
    await vi.runAllTimersAsync();
    document.querySelectorAll("iframe").forEach((f) => f.remove());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const frames = () => document.querySelectorAll("iframe");
  const build: BuildPrintFrame = async (cancelled) => {
    const made = createPrintFrame("<!doctype html><p>hi</p>");
    if (made === NO_FRAME_DOCUMENT) return made;
    await settleFrame(made.doc, made.win);
    return cancelled() ? null : made.frame;
  };

  it("makes an invisible frame that is not display:none, one at a time", () => {
    const a = createPrintFrame();
    expect(a).not.toBe(NO_FRAME_DOCUMENT);
    const b = createPrintFrame();
    expect(frames()).toHaveLength(1);
    const style = (b as { frame: HTMLIFrameElement }).frame.style;
    expect(style.opacity).toBe("0");
    expect(style.display).toBe("");
  });

  it("prints a prepared frame synchronously when the key is still current", async () => {
    const slot = createPrintSlot<number>((a, b) => a === b);
    slot.prepare(1, build);
    await vi.advanceTimersByTimeAsync(300);
    expect(printSpy).not.toHaveBeenCalled();
    slot.print(1, build);
    expect(printSpy).toHaveBeenCalledTimes(1); // no await: inside the tap
    await vi.advanceTimersByTimeAsync(PRINT_FRAME_LIFETIME_MS + 1);
    expect(frames()).toHaveLength(0);
  });

  it("rebuilds when the key changed after prepare", async () => {
    const slot = createPrintSlot<number>((a, b) => a === b);
    slot.prepare(1, build);
    await vi.advanceTimersByTimeAsync(300);
    slot.print(2, build);
    expect(printSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it("drops an unused frame on discard, and a superseded prepare never prints", async () => {
    const slot = createPrintSlot<number>((a, b) => a === b);
    slot.prepare(1, build);
    await vi.advanceTimersByTimeAsync(300);
    slot.discard();
    expect(frames()).toHaveLength(0);
    slot.prepare(1, build);
    slot.prepare(2, build);
    await vi.advanceTimersByTimeAsync(300);
    expect(frames()).toHaveLength(1);
    expect(printSpy).not.toHaveBeenCalled();
  });

  it("falls back to window.print when no frame document is available", async () => {
    const slot = createPrintSlot<number>((a, b) => a === b);
    slot.print(1, async () => NO_FRAME_DOCUMENT);
    await vi.advanceTimersByTimeAsync(1);
    expect(window.print).toHaveBeenCalledTimes(1);
  });
});
