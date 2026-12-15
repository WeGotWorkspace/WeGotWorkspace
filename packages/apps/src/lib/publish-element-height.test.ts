// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishElementHeight } from "@/lib/publish-element-height";

type Notify = (entries: Partial<ResizeObserverEntry>[]) => void;

function stubResizeObserver() {
  const observer = {
    notify: (() => {}) as Notify,
    disconnect: vi.fn(),
    options: undefined as unknown,
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: Notify) {
        observer.notify = callback;
      }
      observe(_element: Element, options?: unknown) {
        observer.options = options;
      }
      disconnect = observer.disconnect;
    },
  );
  return observer;
}

const borderBox = (blockSize: number): Partial<ResizeObserverEntry> => ({
  borderBoxSize: [{ blockSize, inlineSize: 100 }],
});

describe("publishElementHeight", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sets the height on the host and clears it on cleanup", () => {
    const host = document.createElement("div");
    const element = document.createElement("div");
    Object.defineProperty(element, "offsetHeight", { value: 64 });
    const cleanup = publishElementHeight(host, element, "--bar-height");
    expect(host.style.getPropertyValue("--bar-height")).toBe("64px");
    cleanup?.();
    expect(host.style.getPropertyValue("--bar-height")).toBe("");
  });

  it("follows resizes from the observer entry, without reading layout", () => {
    const observer = stubResizeObserver();
    const host = document.createElement("div");
    const element = document.createElement("div");
    const offsetHeight = vi.fn(() => 40);
    Object.defineProperty(element, "offsetHeight", { get: offsetHeight });
    const cleanup = publishElementHeight(host, element, "--bar-height");
    expect(observer.options).toEqual({ box: "border-box" });
    expect(offsetHeight).toHaveBeenCalledTimes(1);
    observer.notify([borderBox(72.4)]);
    expect(host.style.getPropertyValue("--bar-height")).toBe("72px");
    expect(offsetHeight).toHaveBeenCalledTimes(1);
    cleanup?.();
    expect(observer.disconnect).toHaveBeenCalled();
  });

  it("only writes when the rounded height changes", () => {
    const observer = stubResizeObserver();
    const host = document.createElement("div");
    const element = document.createElement("div");
    Object.defineProperty(element, "offsetHeight", { value: 40 });
    const setProperty = vi.spyOn(host.style, "setProperty");
    publishElementHeight(host, element, "--bar-height");
    expect(setProperty).toHaveBeenCalledTimes(1);
    observer.notify([borderBox(40)]);
    observer.notify([borderBox(40.3)]);
    expect(setProperty).toHaveBeenCalledTimes(1);
    observer.notify([borderBox(41)]);
    expect(setProperty).toHaveBeenCalledTimes(2);
    expect(host.style.getPropertyValue("--bar-height")).toBe("41px");
  });

  it("accepts a single border-box size and falls back to the element without one", () => {
    const observer = stubResizeObserver();
    const host = document.createElement("div");
    const element = document.createElement("div");
    let height = 10;
    Object.defineProperty(element, "offsetHeight", { get: () => height });
    publishElementHeight(host, element, "--bar-height");
    observer.notify([
      { borderBoxSize: { blockSize: 30, inlineSize: 1 } as unknown as ResizeObserverSize[] },
    ]);
    expect(host.style.getPropertyValue("--bar-height")).toBe("30px");
    height = 55;
    observer.notify([{}]);
    expect(host.style.getPropertyValue("--bar-height")).toBe("55px");
  });

  it("does nothing without both elements", () => {
    expect(publishElementHeight(null, document.createElement("div"), "--x")).toBeUndefined();
  });
});
