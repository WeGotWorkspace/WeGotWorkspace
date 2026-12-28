import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MEET_PARTIAL_VIEW,
  MEET_PREFETCH_VIEW,
  MeetViewScrollRoot,
  useMeetViewReport,
} from "@/meet-core/src/use-meet-view-report";
import { viewRegistryHarness } from "@/meet-core/src/test-utils/view-registry-harness";

type Callback = (
  entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>,
) => void;

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(
    readonly callback: Callback,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(element: Element) {
    this.observed.push(element);
  }

  disconnect() {
    this.disconnected = true;
  }

  fire(isIntersecting: boolean, intersectionRatio = isIntersecting ? 1 : 0) {
    this.callback(this.observed.map((target) => ({ target, isIntersecting, intersectionRatio })));
  }
}

function Tile({
  registry,
  featured = false,
  trackInView,
}: {
  registry: ReturnType<typeof viewRegistryHarness>["registry"];
  featured?: boolean;
  trackInView?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useMeetViewReport("ada", ref, { featured, trackInView }, registry);
  return <div ref={ref} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  FakeIntersectionObserver.instances = [];
});

describe("useMeetViewReport", () => {
  it("reports a tile scrolled out of view as not shown, and back when it returns", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const { registry, sent, advance } = viewRegistryHarness();
    const view = render(<Tile registry={registry} />);
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true });

    const [observer] = FakeIntersectionObserver.instances;
    expect(observer?.observed).toHaveLength(1);
    observer!.fire(false);
    advance(2_000);
    expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });

    advance(1_000);
    observer!.fire(true);
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true });

    view.unmount();
    expect(observer!.disconnected).toBe(true);
  });

  it("counts a tile that only touches the clip edge as not shown", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const { registry, sent, advance } = viewRegistryHarness();
    render(<Tile registry={registry} />);
    advance(150);
    const [observer] = FakeIntersectionObserver.instances;
    // The first tile of the next grid page: adjacent, so intersecting at ratio 0.
    observer!.fire(true, 0);
    advance(2_000);
    expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });
    advance(1_000);
    observer!.fire(true, 0.2);
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true });
  });

  it("asks for the small view while a tile is only partly in view", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 400, height: 300 } as DOMRect);
    try {
      const { registry, sent, advance } = viewRegistryHarness();
      render(<Tile registry={registry} />);
      advance(150);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 400, h: 300 });
      const [observer] = FakeIntersectionObserver.instances;
      // The partial row of the phone grid: a third of the tile in view.
      observer!.fire(true, 0.3);
      advance(2_000);
      expect(sent.at(-1)?.frame).toMatchObject({
        on: true,
        w: MEET_PARTIAL_VIEW.w,
        h: MEET_PARTIAL_VIEW.h,
      });
      // Scrolled in: the full size again, after the short step-up wait.
      advance(1_000);
      observer!.fire(true, 1);
      advance(150);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 400, h: 300 });
    } finally {
      rect.mockRestore();
    }
  });

  it("asks for the prefetch view while a tile is just below a scrolling grid", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 180, height: 270 } as DOMRect);
    try {
      const { registry, sent, advance } = viewRegistryHarness();
      const root = document.createElement("ul");
      render(
        <MeetViewScrollRoot.Provider value={{ root, rowPx: 282 }}>
          <Tile registry={registry} />
        </MeetViewScrollRoot.Provider>,
      );
      const [inView, near] = FakeIntersectionObserver.instances;
      expect(near?.observed).toHaveLength(1);
      // The band below the grid is one row of it.
      expect(near?.options).toMatchObject({ root, rootMargin: "0px 0px 282px 0px" });
      // Below the view, inside the prefetch margin: a tiny picture.
      inView!.fire(false);
      near!.fire(true);
      advance(2_000);
      expect(sent.at(-1)?.frame).toMatchObject({
        on: true,
        w: MEET_PREFETCH_VIEW.w,
        h: MEET_PREFETCH_VIEW.h,
      });
      // Further down: nothing.
      advance(1_000);
      near!.fire(false);
      advance(2_000);
      expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });
      // Scrolled in: the full size. The prefetch view went out first, so the
      // step up waits out the minimum interval between two frames.
      advance(1_000);
      near!.fire(true);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: MEET_PREFETCH_VIEW.w });
      inView!.fire(true, 1);
      advance(250);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 180, h: 270 });
    } finally {
      rect.mockRestore();
    }
  });

  it("counts a tile under the call controls as partly in view, and full once clear of them", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 307, height: 232 } as DOMRect);
    try {
      const { registry, sent, advance } = viewRegistryHarness();
      const root = document.createElement("ul");
      render(
        <MeetViewScrollRoot.Provider value={{ root, rowPx: 248, coveredPx: 92 }}>
          <Tile registry={registry} />
        </MeetViewScrollRoot.Provider>,
      );
      const [inView, , clear] = FakeIntersectionObserver.instances;
      // The grid without the band the controls cover.
      expect(clear?.options).toMatchObject({ root, rootMargin: "0px 0px -92px 0px" });
      // On screen, but most of it under the controls: the small view, never hidden.
      inView!.fire(true, 1);
      clear!.fire(true, 0.4);
      advance(2_000);
      expect(sent.at(-1)?.frame).toMatchObject({
        on: true,
        w: MEET_PARTIAL_VIEW.w,
        h: MEET_PARTIAL_VIEW.h,
      });
      // Scrolled clear of the controls: the full size.
      advance(1_000);
      clear!.fire(true, 1);
      advance(2_000);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 307, h: 232 });
    } finally {
      rect.mockRestore();
    }
  });

  it("the heartbeat's re-check corrects a tile the observers missed coming into view", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 180,
      bottom: 270,
      width: 180,
      height: 270,
    } as DOMRect);
    try {
      const { registry, sent, advance } = viewRegistryHarness();
      render(<Tile registry={registry} />);
      const [inView] = FakeIntersectionObserver.instances;
      // The observers said "out of view" and then never fired again.
      inView!.fire(false);
      advance(3_000);
      expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });
      // The tile is on screen: the next heartbeat measures it and reports it.
      registry.refresh();
      advance(500);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 180, h: 270 });
      // The evidence line is for the Meet debug flag only.
      expect(info).not.toHaveBeenCalled();
    } finally {
      rect.mockRestore();
      info.mockRestore();
    }
  });

  it("the heartbeat's re-check corrects a tile the observers left at partial", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 180,
      bottom: 270,
      width: 180,
      height: 270,
    } as DOMRect);
    try {
      const { registry, sent, advance } = viewRegistryHarness();
      const root = document.createElement("ul");
      render(
        <MeetViewScrollRoot.Provider value={{ root, rowPx: 286, coveredPx: 92 }}>
          <Tile registry={registry} />
        </MeetViewScrollRoot.Provider>,
      );
      const [inView, , clear] = FakeIntersectionObserver.instances;
      // The observers last said: under the controls. Then they never fired again.
      inView!.fire(true, 1);
      clear!.fire(true, 0.4);
      advance(2_000);
      expect(sent.at(-1)?.frame).toMatchObject({
        on: true,
        w: MEET_PARTIAL_VIEW.w,
        h: MEET_PARTIAL_VIEW.h,
        maxH: 180,
        maxFps: 10,
      });
      // The tile is fully clear: the next heartbeat measures it and reports full.
      registry.refresh();
      advance(500);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 180, h: 270 });
      expect(sent.at(-1)?.frame).not.toHaveProperty("maxH");
    } finally {
      rect.mockRestore();
    }
  });

  it("measures a scroll-in the observers missed right after the scroll (#2977)", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const root = document.createElement("div");
    root.style.overflow = "hidden";
    document.body.append(root);
    const box = (top: number, height: number) =>
      ({ left: 0, right: 180, top, bottom: top + height, width: 180, height }) as DOMRect;
    // The grid shows 0–600; the tile starts two rows below it.
    let tileTop = 1_200;
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return this === root ? box(0, 600) : box(tileTop, 270);
      });
    try {
      const { registry, sent, advance } = viewRegistryHarness();
      render(
        <MeetViewScrollRoot.Provider value={{ root, rowPx: 282 }}>
          <Tile registry={registry} />
        </MeetViewScrollRoot.Provider>,
        { container: root.appendChild(document.createElement("div")) },
      );
      const [inView, near] = FakeIntersectionObserver.instances;
      inView!.fire(false);
      near!.fire(false);
      advance(3_000);
      expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });

      // Scrolled so the tile is just below the view; the prefetch observer stays silent.
      tileTop = 700;
      root.dispatchEvent(new Event("scroll"));
      advance(2_000);
      expect(sent.at(-1)?.frame).toMatchObject({
        on: true,
        w: MEET_PREFETCH_VIEW.w,
        h: MEET_PREFETCH_VIEW.h,
      });

      // Scrolled in; the in-view observer stays silent too.
      tileTop = 100;
      root.dispatchEvent(new Event("scroll"));
      advance(99);
      expect(sent.at(-1)?.frame).toMatchObject({ w: MEET_PREFETCH_VIEW.w });
      // 100 ms after the scroll, plus the short step-up wait: not the heartbeat's second.
      advance(1 + 150);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 180, h: 270 });
    } finally {
      rect.mockRestore();
      root.remove();
    }
  });

  it("measures once per scroll burst, after the observers had their turn", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const root = document.createElement("div");
    const { registry, advance } = viewRegistryHarness();
    const recheck = vi.fn();
    const entry = registry.register("ada", { featured: false, recheck, node: () => root });
    try {
      for (let i = 0; i < 5; i += 1) {
        registry.scrolled();
        advance(20);
      }
      expect(recheck).toHaveBeenCalledTimes(1);
      registry.scrolled();
      advance(99);
      expect(recheck).toHaveBeenCalledTimes(1);
      advance(1);
      expect(recheck).toHaveBeenCalledTimes(2);
    } finally {
      entry.unregister();
    }
  });

  it("the re-check leaves a tile that is really out of view alone", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 2_000,
      right: 180,
      bottom: 2_270,
      width: 180,
      height: 270,
    } as DOMRect);
    try {
      const { registry, sent, advance } = viewRegistryHarness();
      render(<Tile registry={registry} />);
      FakeIntersectionObserver.instances[0]!.fire(false);
      advance(3_000);
      registry.refresh();
      advance(500);
      expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });
    } finally {
      rect.mockRestore();
    }
  });

  it("does not prefetch outside a scrolling grid", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const { registry } = viewRegistryHarness();
    render(<Tile registry={registry} />);
    expect(FakeIntersectionObserver.instances).toHaveLength(1);
  });

  it("counts the tile as in view where IntersectionObserver is missing", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { registry, sent, advance } = viewRegistryHarness();
    render(<Tile registry={registry} />);
    advance(5_000);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true });
  });

  it.each([
    ["a featured tile", { featured: true }],
    ["the mini player card", { trackInView: false }],
  ])("does not watch scrolling for %s", (_label, props) => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const { registry, sent, advance } = viewRegistryHarness();
    render(<Tile registry={registry} {...props} />);
    advance(5_000);
    expect(FakeIntersectionObserver.instances).toHaveLength(0);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true });
  });
});
