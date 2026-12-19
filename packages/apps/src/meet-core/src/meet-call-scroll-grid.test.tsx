/**
 * @vitest-environment jsdom
 */
import { useContext } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeetCallScrollGrid } from "@/meet-core/src/meet-call-scroll-grid";
import { MeetViewScrollRoot } from "@/meet-core/src/use-meet-view-report";

afterEach(cleanup);

const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"];

function Probe({ id }: { id: string }) {
  const scroll = useContext(MeetViewScrollRoot);
  return <span data-testid={`tile-${id}`} data-root={scroll?.root.tagName ?? "none"} />;
}

describe("MeetCallScrollGrid", () => {
  it("gives everyone a tile in one list, the lead first, with no page controls", () => {
    const { container } = render(
      <MeetCallScrollGrid
        ids={ids}
        lead={<span data-testid="self" />}
        className="meet-call-stage__grid"
        itemClassName="meet-call-stage__grid-item"
        renderTile={(id) => <Probe id={id} />}
      />,
    );
    const lists = container.querySelectorAll("ul");
    expect(lists).toHaveLength(1);
    const items = lists[0]!.querySelectorAll(":scope > li");
    expect(items).toHaveLength(12);
    expect(items[0]!.querySelector("[data-testid='self']")).toBeTruthy();
    expect(lists[0]!.dataset.count).toBe("12");
    expect(container.querySelector("nav, [aria-current='page']")).toBeNull();
  });

  it("is the scroll root of every tile's view report", () => {
    const { getByTestId } = render(
      <MeetCallScrollGrid
        ids={ids}
        className="meet-call-phone__grid"
        itemClassName="meet-call-phone__item"
        renderTile={(id) => <Probe id={id} />}
      />,
    );
    expect(getByTestId("tile-k").dataset.root).toBe("UL");
  });

  it("tells the stage when the user scrolls", () => {
    const onActivity = vi.fn();
    const { container } = render(
      <MeetCallScrollGrid
        ids={ids}
        className="meet-call-stage__grid"
        itemClassName="meet-call-stage__grid-item"
        renderTile={(id) => <Probe id={id} />}
        onActivity={onActivity}
      />,
    );
    fireEvent.scroll(container.querySelector("ul")!);
    expect(onActivity).toHaveBeenCalled();
  });
});
