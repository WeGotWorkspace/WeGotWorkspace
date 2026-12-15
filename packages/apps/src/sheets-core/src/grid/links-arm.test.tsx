import { afterEach, describe, expect, it, vi } from "vitest";
import { armLink, fireLink } from "./links";

function press(el: HTMLElement) {
  const down = new MouseEvent("pointerdown", { button: 0, bubbles: true }) as PointerEvent;
  Object.defineProperty(down, "target", { value: el });
  armLink(down);
  fireLink(new MouseEvent("pointerup", { button: 0 }) as PointerEvent);
}

describe("armLink on a merge continuation", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const setup = (anchorActive: boolean) => {
    document.body.innerHTML = `<div id="g-cell-0-0" class="sx-cell${anchorActive ? " is-active" : ""}"></div>
      <div id="piece" class="sx-cell is-merged-cont" data-href="https://example.org/" data-merge-anchor="g-cell-0-0">x</div>`;
    vi.useFakeTimers();
    return vi.spyOn(window, "open").mockImplementation(() => null);
  };

  it("opens on a plain click when the anchor is active", () => {
    const open = setup(true);
    press(document.getElementById("piece")!);
    vi.advanceTimersByTime(1000);
    expect(open).toHaveBeenCalledWith("https://example.org/", "_blank", "noopener,noreferrer");
  });

  it("does not open when the anchor is not active", () => {
    const open = setup(false);
    press(document.getElementById("piece")!);
    vi.advanceTimersByTime(1000);
    expect(open).not.toHaveBeenCalled();
  });
});
