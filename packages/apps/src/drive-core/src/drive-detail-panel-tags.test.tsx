import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DriveDetailPanel } from "@/drive-core/src/drive-detail-panel";
import { DriveRowTags, fittingChipCount } from "@/drive-core/src/drive-row-tags";
import { driveLabels } from "@/drive-core/src/drive-labels";
import type { DriveFile } from "@/lib/files/drive-models";
import { TooltipProvider } from "@/ui/tooltip";

afterEach(cleanup);

const withTooltips = (node: ReactElement) => <TooltipProvider>{node}</TooltipProvider>;

function file(tags: string[]): DriveFile {
  return {
    id: "plan.txt",
    title: "plan.txt",
    category: "File",
    date: "",
    excerpt: "",
    body: [],
    notebook: "",
    tags,
    wordCount: 0,
    parent: "My Drive",
    kind: "file",
    size: "1 B",
  };
}

describe("DriveDetailPanel tags (#2402)", () => {
  it("removes a tag through the chip and offers the add control", () => {
    const onRemoveTag = vi.fn();
    render(
      withTooltips(
        <DriveDetailPanel
          labels={driveLabels}
          file={file(["client-a", "review"])}
          onClose={() => undefined}
          onAddTag={vi.fn()}
          onRemoveTag={onRemoveTag}
        />,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove tag client-a" }));

    expect(onRemoveTag).toHaveBeenCalledWith("client-a");
    expect(screen.getByText("Add a tag")).not.toBeNull();
  });

  it("shows tags read-only without handlers and hides the section when there are none", () => {
    const { rerender } = render(
      withTooltips(
        <DriveDetailPanel
          labels={driveLabels}
          file={file(["client-a"])}
          onClose={() => undefined}
        />,
      ),
    );
    expect(screen.getByText("client-a")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Remove tag client-a" })).toBeNull();
    expect(screen.queryByText("Add a tag")).toBeNull();

    rerender(
      withTooltips(
        <DriveDetailPanel labels={driveLabels} file={file([])} onClose={() => undefined} />,
      ),
    );
    expect(screen.queryByRole("region", { name: driveLabels.detailTags })).toBeNull();
  });
});

describe("DriveRowTags", () => {
  it("is a +n button for every tag that is not shown, and nothing without tags", () => {
    // jsdom has no layout: no chip fits, so every tag sits behind the button.
    render(<DriveRowTags tags={["a", "b", "c", "d"]} />);
    expect(screen.getByRole("button", { name: "Show all 4 tags" }).textContent).toBe("+4");

    cleanup();
    const { container } = render(<DriveRowTags tags={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("edits in place where the row may be tagged: the cell opens the field, Enter adds", () => {
    const onAdd = vi.fn();
    const onOpenChange = vi.fn();
    const editor = { onAdd, onRemove: vi.fn(), suggestions: ["client-a"], onOpenChange };
    const { rerender } = render(<DriveRowTags tags={[]} editor={{ ...editor, open: false }} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit tags" }));
    expect(onOpenChange).toHaveBeenCalledWith(true);

    rerender(<DriveRowTags tags={[]} editor={{ ...editor, open: true }} />);
    const input = screen.getByRole("combobox", { name: "Add a tag" });
    fireEvent.change(input, { target: { value: "finance" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAdd).toHaveBeenCalledWith("finance");
  });

  it("names its tags to a screen reader and lets the row's arrows and Escape through", () => {
    const onRowKey = vi.fn();
    const editor = {
      onAdd: vi.fn(),
      onRemove: vi.fn(),
      suggestions: [],
      open: false,
      onOpenChange: vi.fn(),
    };
    render(
      <div onKeyDown={(event) => onRowKey(event.key)}>
        <DriveRowTags tags={["client-a", "finance"]} editor={editor} />
      </div>,
    );
    const cell = screen.getByRole("button", { name: "Edit tags: client-a, finance" });
    for (const key of ["ArrowDown", "Escape", "Enter", " "]) fireEvent.keyDown(cell, { key });
    expect(onRowKey.mock.calls.map(([key]) => key)).toEqual(["ArrowDown", "Escape"]);
  });
});

describe("fittingChipCount", () => {
  it("shows whole chips that fit, keeps room for +n, and caps at three", () => {
    // Plenty of room: three chips, and the fourth tag still needs +n.
    expect(fittingChipCount([60, 60, 60], 4, 400)).toBe(3);
    // Everything fits and nothing is left out: no +n room needed.
    expect(fittingChipCount([60, 60], 2, 130)).toBe(2);
    // The second chip fits, but then +n would not: show one chip and +n.
    expect(fittingChipCount([60, 60], 3, 130)).toBe(1);
    // Not even one chip next to +n: all behind the button.
    expect(fittingChipCount([100], 2, 100)).toBe(0);
  });
});
