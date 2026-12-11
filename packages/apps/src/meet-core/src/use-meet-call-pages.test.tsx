import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEET_MINI_PLAYER_LEVEL_SAMPLE_MS } from "@/meet-core/src/use-meet-speech-levels";
import { MEET_VISIBLE_TILES_TUNING } from "@/meet-core/src/meet-visible-tiles";
import { useMeetCallPages } from "@/meet-core/src/use-meet-call-pages";
import { MeetCallPagedGrid } from "@/meet-core/src/meet-call-paged-grid";

const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useMeetCallPages", () => {
  it("pages people by the per-page count", () => {
    const levelsRef = { current: {} };
    const { result, rerender } = renderHook(
      ({ perPage }) => useMeetCallPages({ remoteIds: ids, perPage, pinnedId: null, levelsRef }),
      { initialProps: { perPage: 4 } },
    );
    expect(result.current.pages.map((page) => page.length)).toEqual([4, 4, 1]);
    rerender({ perPage: 9 });
    expect(result.current.pages).toEqual([ids]);
  });

  it("moves someone who keeps speaking onto the page the user looks at", () => {
    vi.useFakeTimers();
    const levelsRef = { current: {} as Record<string, number> };
    const { result } = renderHook(() =>
      useMeetCallPages({ remoteIds: ids, perPage: 4, pinnedId: null, levelsRef }),
    );
    act(() => result.current.setCurrent(1));
    expect(result.current.current).toBe(1);
    expect(result.current.pages[1]).not.toContain("a");

    levelsRef.current = { a: 1 };
    // A short sound does not move tiles.
    act(() => {
      vi.advanceTimersByTime(MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 2);
    });
    expect(result.current.pages[1]).not.toContain("a");
    act(() => {
      vi.advanceTimersByTime(MEET_VISIBLE_TILES_TUNING.promoteAfterMs);
    });
    expect(result.current.pages[1]).toContain("a");
    expect(result.current.pages.flat().sort()).toEqual([...ids].sort());
  });

  it("keeps the pinned person on the current page", () => {
    const levelsRef = { current: {} };
    const { result } = renderHook(() =>
      useMeetCallPages({ remoteIds: ids, perPage: 4, pinnedId: "i", levelsRef }),
    );
    expect(result.current.pages[0]).toContain("i");
    act(() => result.current.setCurrent(1));
    expect(result.current.pages[1]).toContain("i");
  });

  it("clamps the current page when pages go away", () => {
    const levelsRef = { current: {} };
    const { result, rerender } = renderHook(
      ({ remoteIds }) => useMeetCallPages({ remoteIds, perPage: 4, pinnedId: null, levelsRef }),
      { initialProps: { remoteIds: ids } },
    );
    act(() => result.current.setCurrent(2));
    rerender({ remoteIds: ids.slice(0, 5) });
    expect(result.current.pages).toHaveLength(2);
    expect(result.current.current).toBe(1);
  });
});

describe("MeetCallPagedGrid", () => {
  const pages = [["a", "b"], ["c", "d"], ["e"]];

  it("leads page one with the self tile and marks tiles on other pages off page", () => {
    render(
      <MeetCallPagedGrid
        pages={pages}
        current={1}
        onCurrentChange={() => {}}
        self={<span>self</span>}
        renderTile={(id, offPage) => <span data-off={offPage ? "yes" : "no"}>{id}</span>}
      />,
    );
    const lists = screen.getAllByRole("list");
    expect(lists).toHaveLength(3);
    expect(lists[0]?.textContent).toBe("selfab");
    expect(screen.getByText("a").dataset.off).toBe("yes");
    expect(screen.getByText("c").dataset.off).toBe("no");
    expect(screen.getByText("e").dataset.off).toBe("yes");
  });

  it("shows one dot per page and scrolls to a page on click", () => {
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo;
    render(
      <MeetCallPagedGrid
        pages={pages}
        current={0}
        onCurrentChange={() => {}}
        self={null}
        renderTile={(id) => id}
      />,
    );
    const dots = screen.getAllByRole("button", { name: /^Page \d of 3$/ });
    expect(dots).toHaveLength(3);
    expect(dots[0]?.getAttribute("aria-current")).toBe("page");
    fireEvent.click(dots[2]!);
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ left: expect.any(Number) }));
  });

  it('can show "+N" instead: the people on other pages, and a press goes to the next page', () => {
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo;
    render(
      <MeetCallPagedGrid
        pages={pages}
        current={1}
        onCurrentChange={() => {}}
        self={null}
        renderTile={(id) => id}
        indicator="count"
      />,
    );
    const more = screen.getByRole("button", { name: "3 more people, show page 3 of 3" });
    expect(more.textContent).toBe("+3");
    expect(screen.queryAllByRole("button", { name: /^Page / })).toHaveLength(0);
    fireEvent.click(more);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("shows no dots for a single page", () => {
    render(
      <MeetCallPagedGrid
        pages={[["a"]]}
        current={0}
        onCurrentChange={() => {}}
        self={null}
        renderTile={(id) => id}
      />,
    );
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("reports the page the scroller settled on", () => {
    const onCurrentChange = vi.fn();
    const { container } = render(
      <MeetCallPagedGrid
        pages={pages}
        current={0}
        onCurrentChange={onCurrentChange}
        self={null}
        renderTile={(id) => id}
      />,
    );
    const scroller = container.querySelector<HTMLElement>(".meet-call-pages__scroller")!;
    Object.defineProperty(scroller, "clientWidth", { value: 400, configurable: true });
    scroller.scrollLeft = 800;
    fireEvent(scroller, new Event("scrollend"));
    expect(onCurrentChange).toHaveBeenLastCalledWith(2);
  });
});
