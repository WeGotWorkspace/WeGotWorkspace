import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeetCallScrollGrid } from "@/meet-core/src/meet-call-scroll-grid";
import { meetViewRegistry } from "@/meet-core/src/meet-view-registry";
import { useMeetViewReport } from "@/meet-core/src/use-meet-view-report";
import { viewRegistryHarness } from "@/meet-core/src/test-utils/view-registry-harness";

type Registry = ReturnType<typeof viewRegistryHarness>["registry"];

function Tile({
  id,
  registry,
  reports = true,
}: {
  id: string;
  registry: Registry;
  reports?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useMeetViewReport(reports ? id : null, ref, { featured: false }, registry);
  return <div ref={ref} data-tile={id} />;
}

const mounted = (id: string) => document.querySelector(`[data-tile="${id}"]`);

/**
 * The registry must hold the tile that is in the page: a tile that moves or
 * remounts leaves exactly its mounted node registered (the stability runs'
 * freeze looked like an old node kept after a move).
 */
describe("view registry follows a tile that moves", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("a tile remounted under a new parent", () => {
    const { registry } = viewRegistryHarness();
    const { rerender } = render(
      <section>
        <Tile id="ada" registry={registry} />
      </section>,
    );
    const first = mounted("ada");
    rerender(
      <article>
        <Tile id="ada" registry={registry} />
      </article>,
    );
    const now = mounted("ada");
    expect(now).not.toBe(first);
    expect(registry.nodes("ada")).toEqual([now]);
    expect(now?.isConnected).toBe(true);
  });

  it("a tile that starts reporting after it mounted (its stream arrives)", () => {
    const { registry } = viewRegistryHarness();
    const { rerender } = render(<Tile id="ada" registry={registry} reports={false} />);
    expect(registry.nodes("ada")).toEqual([]);
    rerender(<Tile id="ada" registry={registry} />);
    expect(registry.nodes("ada")).toEqual([mounted("ada")]);
  });

  it("tiles reordered in the call grid, a newcomer moved onto the first screen", () => {
    const { registry } = viewRegistryHarness();
    const grid = (ids: string[]) => (
      <MeetCallScrollGrid
        ids={ids}
        className="grid"
        itemClassName="item"
        renderTile={(id) => <Tile id={id} registry={registry} />}
      />
    );
    const { rerender } = render(grid(["ada", "bob", "cy"]));
    rerender(grid(["ada", "bob", "cy", "dee"]));
    const dee = mounted("dee");
    // The newcomer speaks: it swaps with the first screen's quietest tile.
    rerender(grid(["dee", "bob", "cy", "ada"]));
    rerender(grid(["dee", "ada", "cy", "bob"]));
    for (const id of ["ada", "bob", "cy", "dee"]) {
      expect(registry.nodes(id)).toEqual([mounted(id)]);
      expect(mounted(id)?.isConnected).toBe(true);
    }
    expect(mounted("dee")).toBe(dee);
    expect(document.querySelector(".grid")?.firstElementChild?.contains(dee)).toBe(true);
  });

  it("every tile measures again the moment the grid reorders (observers miss keyed moves)", () => {
    const recheck = vi.spyOn(meetViewRegistry, "recheckNow");
    const grid = (ids: string[]) => (
      <MeetCallScrollGrid
        ids={ids}
        className="grid"
        itemClassName="item"
        renderTile={(id) => <div>{id}</div>}
      />
    );
    const { rerender } = render(grid(["ada", "bob"]));
    expect(recheck).not.toHaveBeenCalled();
    rerender(grid(["ada", "bob"]));
    expect(recheck).not.toHaveBeenCalled();
    rerender(grid(["bob", "ada"]));
    expect(recheck).toHaveBeenCalledTimes(1);
  });
});
