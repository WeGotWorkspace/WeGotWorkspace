import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/ui/tooltip";
import { TagGroup } from "./tag";

function renderTagGroup(ui: ReactElement) {
  return render(<TooltipProvider delayDuration={0}>{ui}</TooltipProvider>);
}

describe("TagGroup inline add", () => {
  beforeEach(() => {
    cleanup();
  });

  it("opens an inline combobox and confirms a suggestion with Enter", () => {
    const onAddTag = vi.fn();
    renderTagGroup(
      <TagGroup
        tags={["ideas"]}
        readonly={false}
        suggestions={["ideas", "focus", "shipping"]}
        onAddTag={onAddTag}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "fo" } });
    expect(screen.getByRole("option", { name: "focus" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onAddTag).toHaveBeenCalledWith("focus");
    const still = screen.getByRole("combobox", { name: "Add tag" });
    expect(document.activeElement).toBe(still);
    expect((still as HTMLInputElement).value).toBe("");
  });

  it("places the add control after the existing tags", () => {
    const { container } = renderTagGroup(
      <TagGroup tags={["ideas", "draft"]} readonly={false} onAddTag={() => {}} />,
    );

    const group = container.querySelector(".tag-group");
    const order = [...(group?.children ?? [])].map((node) => node.className);
    expect(order[order.length - 1]).toContain("tag-group__add-button");
    expect(order.slice(0, -1).every((className) => className.includes("tag"))).toBe(true);
  });

  it("closes an empty add field on blur after a successful add", async () => {
    const onAddTag = vi.fn();
    renderTagGroup(<TagGroup tags={[]} readonly={false} suggestions={[]} onAddTag={onAddTag} />);

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    fireEvent.change(input, { target: { value: "next" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const still = screen.getByRole("combobox", { name: "Add tag" });
    expect(document.activeElement).toBe(still);
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.blur(still);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("commits an existing suggestion by item id, not label", () => {
    const onAddTag = vi.fn();
    renderTagGroup(
      <TagGroup
        tags={[]}
        readonly={false}
        suggestions={[{ id: "group-friends", label: "Friends" }]}
        allowCreate={false}
        onAddTag={onAddTag}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Add tag" }), {
      target: { value: "Fri" },
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: "Friends" }));

    expect(onAddTag).toHaveBeenCalledWith("group-friends");
  });

  it("omits create-on-type when allowCreate is false", () => {
    const onAddTag = vi.fn();
    renderTagGroup(
      <TagGroup
        tags={[]}
        readonly={false}
        suggestions={["ideas"]}
        allowCreate={false}
        onAddTag={onAddTag}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    fireEvent.change(input, { target: { value: "brand-new" } });

    expect(screen.queryByRole("option", { name: "Create “brand-new”" })).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAddTag).not.toHaveBeenCalled();
  });

  it("does not create a tag outside the accepted character set", () => {
    const onAddTag = vi.fn();
    const acceptTag = (value: string) => /^[a-z-]+$/.test(value.trim().toLowerCase());
    renderTagGroup(
      <TagGroup
        tags={[]}
        readonly={false}
        suggestions={[]}
        onAddTag={onAddTag}
        acceptTag={acceptTag}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    fireEvent.change(input, { target: { value: "plan,ning" } });

    expect(screen.queryByRole("option", { name: "Create “plan,ning”" })).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAddTag).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox", { name: "Add tag" })).toBeTruthy();
  });

  it("does not add a tag the note already has in a different case", () => {
    const onAddTag = vi.fn();
    renderTagGroup(
      <TagGroup tags={["work"]} readonly={false} suggestions={[]} onAddTag={onAddTag} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    fireEvent.change(input, { target: { value: "Work" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onAddTag).not.toHaveBeenCalled();
  });

  it("shows a hint when a typed tag is rejected", () => {
    const onAddTag = vi.fn();
    const acceptTag = (value: string) => /^[a-z-]+$/.test(value.trim().toLowerCase());
    renderTagGroup(
      <TagGroup
        tags={[]}
        readonly={false}
        suggestions={[]}
        onAddTag={onAddTag}
        acceptTag={acceptTag}
        rejectHint="Use letters a–z and -"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    fireEvent.change(input, { target: { value: "plan ning" } });

    const hint = screen.getByText("Use letters a–z and -");
    expect(hint.id).toBeTruthy();
    expect(input.getAttribute("aria-describedby")).toBe(hint.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAddTag).not.toHaveBeenCalled();
  });

  it("creates a new tag from the typed string", () => {
    const onAddTag = vi.fn();
    renderTagGroup(
      <TagGroup tags={[]} readonly={false} suggestions={["ideas"]} onAddTag={onAddTag} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    fireEvent.change(input, { target: { value: "brand-new" } });
    fireEvent.mouseDown(screen.getByRole("option", { name: "Create “brand-new”" }));

    expect(onAddTag).toHaveBeenCalledWith("brand-new");
  });

  it("closes on Escape without confirming", () => {
    const onAddTag = vi.fn();
    renderTagGroup(
      <TagGroup tags={[]} readonly={false} suggestions={["ideas"]} onAddTag={onAddTag} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Add tag" }), { key: "Escape" });

    expect(onAddTag).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("applies size=lg class on the group for larger tap targets", () => {
    const { container } = renderTagGroup(<TagGroup tags={["ideas"]} readonly size="lg" />);

    expect(container.querySelector(".tag-group--size-lg")).toBeTruthy();
    expect(container.querySelector(".tag--size-lg")).toBeTruthy();
  });

  it("computes the same typeface on the add-tag button and add-tag input", () => {
    const sheet = document.createElement("style");
    sheet.textContent = `
      .tag-group__add-button,
      .tag-group__input {
        font-family: "JetBrains Mono", monospace;
        font-size: 13px;
        font-weight: 500;
        line-height: 1;
        letter-spacing: normal;
      }
      input:not([type="button"]):not([type="submit"]):not([type="reset"]):not(.note-detail-view__title):not(.tag-group__input) {
        font-size: 16px !important;
        font-family: ui-sans-serif !important;
        font-weight: 400 !important;
      }
    `;
    document.head.appendChild(sheet);

    try {
      renderTagGroup(<TagGroup tags={[]} readonly={false} onAddTag={() => {}} size="lg" />);
      const button = screen.getByRole("button", { name: "Add tag" });
      // Copy the values: the live computed style empties once the click
      // swaps the button out of the document.
      const { fontSize, fontFamily, fontWeight, lineHeight, letterSpacing } =
        getComputedStyle(button);
      const buttonStyle = { fontSize, fontFamily, fontWeight, lineHeight, letterSpacing };

      fireEvent.click(button);
      const input = screen.getByRole("combobox", { name: "Add tag" });
      const inputStyle = getComputedStyle(input);

      expect(input.className).toContain("tag-group__input");
      expect(inputStyle.fontSize).toBe(buttonStyle.fontSize);
      expect(inputStyle.fontFamily).toBe(buttonStyle.fontFamily);
      expect(inputStyle.fontWeight).toBe(buttonStyle.fontWeight);
      expect(inputStyle.lineHeight).toBe(buttonStyle.lineHeight);
      expect(inputStyle.letterSpacing).toBe(buttonStyle.letterSpacing);
      expect(inputStyle.fontSize).toBe("13px");
      expect(inputStyle.fontWeight).toBe("500");
    } finally {
      sheet.remove();
    }
  });

  it("defaults to compact md density without size modifier classes", () => {
    const { container } = renderTagGroup(<TagGroup tags={["ideas"]} readonly />);

    expect(container.querySelector(".tag-group--size-lg")).toBeNull();
    expect(container.querySelector(".tag--size-lg")).toBeNull();
  });

  it("calls onRemoveTag when the remove control is clicked", () => {
    const onRemoveTag = vi.fn();
    renderTagGroup(
      <TagGroup tags={["ideas", "draft"]} readonly={false} onRemoveTag={onRemoveTag} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove tag ideas" }));

    expect(onRemoveTag).toHaveBeenCalledTimes(1);
    expect(onRemoveTag).toHaveBeenCalledWith("ideas");
  });

  it("activates the remove control with the keyboard", () => {
    const onRemoveTag = vi.fn();
    renderTagGroup(<TagGroup tags={["ideas"]} readonly={false} onRemoveTag={onRemoveTag} />);

    const remove = screen.getByRole("button", { name: "Remove tag ideas" });
    remove.focus();
    expect(document.activeElement).toBe(remove);
    fireEvent.keyDown(remove, { key: "Enter" });
    fireEvent.click(remove);

    expect(onRemoveTag).toHaveBeenCalledWith("ideas");
  });

  it("removes by item id without a collection tint", () => {
    const onRemoveTag = vi.fn();
    const { container } = renderTagGroup(
      <TagGroup
        tags={[{ id: "group-friends", label: "Friends" }]}
        readonly={false}
        onRemoveTag={onRemoveTag}
        removeAriaLabelFor={(label) => `Remove group ${label}`}
      />,
    );

    const chip = container.querySelector(".tag") as HTMLElement | null;
    expect(chip).toBeTruthy();
    expect(container.querySelector(".tag--collection-tint")).toBeNull();
    expect(chip?.style.getPropertyValue("--collection-row-color")).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Remove group Friends" }));
    expect(onRemoveTag).toHaveBeenCalledWith("group-friends");
  });
});

describe("TagGroup Tab (#2402)", () => {
  beforeEach(() => {
    cleanup();
  });

  it("confirms the typed tag like Enter and keeps the field for the next one", () => {
    const onAddTag = vi.fn();
    renderTagGroup(<TagGroup tags={[]} readonly={false} onAddTag={onAddTag} />);
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    fireEvent.change(input, { target: { value: "wou" } });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(onAddTag).toHaveBeenCalledWith("wou");
    expect(screen.getByRole("combobox", { name: "Add tag" })).not.toBeNull();
  });

  it("leaves Tab alone when nothing is typed, and suggestions are not tab stops", () => {
    const onAddTag = vi.fn();
    renderTagGroup(
      <TagGroup tags={[]} readonly={false} suggestions={["alpha"]} onAddTag={onAddTag} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = screen.getByRole("combobox", { name: "Add tag" });
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
    expect(onAddTag).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "al" } });
    expect(screen.getByRole("option", { name: "alpha" }).getAttribute("tabindex")).toBe("-1");
  });
});

describe("TagGroup inline add keyboard and pointer", () => {
  beforeEach(() => {
    cleanup();
  });

  function openInput(onAddTag = vi.fn(), extra: Record<string, unknown> = {}) {
    renderTagGroup(
      <TagGroup
        tags={[]}
        readonly={false}
        suggestions={["alpha", "beta", "gamma"]}
        onAddTag={onAddTag}
        {...extra}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    return screen.getByRole("combobox", { name: "Add tag" });
  }

  it("moves the highlight with the arrow keys, wrapping around, and commits it", () => {
    const onAddTag = vi.fn();
    const input = openInput(onAddTag);
    // "a" matches alpha, beta and gamma, then offers Create "a" last.
    fireEvent.change(input, { target: { value: "a" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAddTag).toHaveBeenCalledWith("gamma");
  });

  it("offers no suggestions until a character is typed", () => {
    const input = openInput();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    fireEvent.change(input, { target: { value: "b" } });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "beta",
      "Create “b”",
    ]);
  });

  it("ignores the arrow keys when nothing matches", () => {
    const input = openInput();
    fireEvent.change(input, { target: { value: "zzz" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByRole("combobox", { name: "Add tag" })).toBeTruthy();
  });

  it("commits a hovered suggestion on mouse down", () => {
    const onAddTag = vi.fn();
    const input = openInput(onAddTag);
    fireEvent.change(input, { target: { value: "be" } });
    const option = screen.getByRole("option", { name: "beta" });
    fireEvent.mouseEnter(option);
    fireEvent.mouseDown(option);
    expect(onAddTag).toHaveBeenCalledWith("beta");
  });

  it("closes on Escape and on blur with an empty field", () => {
    const input = openInput();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("combobox", { name: "Add tag" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    fireEvent.blur(screen.getByRole("combobox", { name: "Add tag" }));
    expect(screen.queryByRole("combobox", { name: "Add tag" })).toBeNull();
  });

  it("shows the reject hint for a label that fails acceptTag", () => {
    const input = openInput(vi.fn(), {
      acceptTag: (value: string) => /^[a-z-]+$/.test(value),
      rejectHint: "Use a–z and hyphens only",
    });
    fireEvent.change(input, { target: { value: "Bad Tag" } });
    expect(screen.getByText("Use a–z and hyphens only")).toBeTruthy();
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });
});
