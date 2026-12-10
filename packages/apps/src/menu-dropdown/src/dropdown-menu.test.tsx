/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";

beforeAll(() => {
  // Radix positions the menu with these; jsdom has none of them.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

afterEach(() => {
  cleanup();
});

function renderMenu(onA4 = vi.fn()) {
  const items: DropdownMenuEntry[] = [
    { label: "Print", onClick: vi.fn() },
    {
      type: "submenu",
      id: "page-setup",
      label: "Page setup",
      hint: "Letter",
      items: [
        { label: "A4", onClick: onA4 },
        { type: "separator" },
        { label: "Landscape", onClick: vi.fn() },
      ],
    },
  ];
  render(<DropdownMenu trigger={<button type="button">More</button>} items={items} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
  return onA4;
}

const row = (name: RegExp) => screen.getByRole("menuitem", { name });

describe("DropdownMenu submenu", () => {
  it("shows the row with its current value and no popup claim", () => {
    renderMenu();
    const pageSetup = row(/Page setup/);
    expect(pageSetup.textContent).toContain("Letter");
    expect(pageSetup.hasAttribute("aria-haspopup")).toBe(false);
  });

  it("swaps the list in place, with a back row that has focus", () => {
    renderMenu();
    fireEvent.click(row(/Page setup/));
    expect(screen.queryByRole("menuitem", { name: /Print/ })).toBeNull();
    expect(row(/A4/)).toBeTruthy();
    expect(row(/Landscape/)).toBeTruthy();
    expect(document.activeElement).toBe(row(/Page setup/));
  });

  it("goes back to the list and returns focus to the row that opened it", () => {
    renderMenu();
    fireEvent.click(row(/Page setup/));
    fireEvent.click(row(/Page setup/));
    expect(row(/Print/)).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /A4/ })).toBeNull();
    expect(document.activeElement).toBe(row(/Page setup/));
  });

  it("chooses an entry and closes", () => {
    const onA4 = renderMenu();
    fireEvent.click(row(/Page setup/));
    fireEvent.click(row(/A4/));
    expect(onA4).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on Escape and opens on the main list next time", () => {
    renderMenu();
    fireEvent.click(row(/Page setup/));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
    expect(row(/Print/)).toBeTruthy();
  });

  it("reports the menu closed when it unmounts while open", () => {
    const onOpenChange = vi.fn();
    const { unmount } = render(
      <DropdownMenu
        trigger={<button type="button">More</button>}
        items={[{ label: "Print", onClick: vi.fn() }]}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("reports nothing on unmount when the menu was closed", () => {
    const onOpenChange = vi.fn();
    const { unmount } = render(
      <DropdownMenu
        trigger={<button type="button">More</button>}
        items={[{ label: "Print", onClick: vi.fn() }]}
        onOpenChange={onOpenChange}
      />,
    );
    unmount();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("DropdownMenu search", () => {
  function renderSearch(onChange = vi.fn(), value = "") {
    const items: DropdownMenuEntry[] = [{ label: "Alpha", onClick: vi.fn() }];
    render(
      <DropdownMenu
        trigger={<button type="button">More</button>}
        items={items}
        search={{ value, onChange, label: "Find a column", placeholder: "Search" }}
      />,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
    return onChange;
  }

  it("shows a search field above the rows", () => {
    renderSearch();
    expect(screen.getByRole("searchbox", { name: "Find a column" })).toBeTruthy();
    expect(row(/Alpha/)).toBeTruthy();
  });

  it("reports what is typed in the field", () => {
    const onChange = renderSearch();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a column" }), {
      target: { value: "ab" },
    });
    expect(onChange).toHaveBeenCalledWith("ab");
  });

  it("sends a letter typed on a row to the field", () => {
    const onChange = renderSearch(vi.fn(), "a");
    fireEvent.keyDown(row(/Alpha/), { key: "b" });
    expect(onChange).toHaveBeenCalledWith("ab");
  });

  it("leaves space, shortcuts and Escape to the menu", () => {
    const onChange = renderSearch();
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: " " });
    fireEvent.keyDown(menu, { key: "c", ctrlKey: true });
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Find a column" }), { key: "Escape" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves from the field to the first row with ArrowDown", () => {
    renderSearch();
    const field = screen.getByRole("searchbox", { name: "Find a column" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(document.activeElement).toBe(row(/Alpha/));
  });

  it("does not render a field without search", () => {
    renderMenu();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});

describe("DropdownMenu rows", () => {
  it("shows a heading and keeps the menu open on a keepOpen row", () => {
    const onClick = vi.fn();
    const items: DropdownMenuEntry[] = [
      { type: "heading", label: "Columns" },
      { label: "Toggle", keepOpen: true, onClick },
    ];
    render(<DropdownMenu trigger={<button type="button">More</button>} items={items} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
    expect(screen.getByText("Columns")).toBeTruthy();
    fireEvent.click(row(/Toggle/));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(row(/Toggle/)).toBeTruthy();
  });
});
