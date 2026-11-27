import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetGrid } from "@/sheets-core/src/grid/sheet-grid";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function SheetGridHarness({
  rowCount = 3000,
  sheetIndex = 0,
}: {
  rowCount?: number;
  sheetIndex?: number;
}) {
  const { source, sheet, selection, editor, commands, focusRequest } = useMockSheetState(
    rowCount,
    sheetIndex,
  );
  return (
    <SheetsStoryScope className="flex h-[100dvh] flex-col p-4">
      <div className="sheets-workspace__paper paper-sheet">
        <SheetGrid
          sheet={sheet}
          selection={selection}
          editor={editor}
          onClearRange={(range) => source.clearRange(sheet.id, range)}
          onToggleStyle={commands.toggleStyle}
          focusRequest={focusRequest}
          locale="nl-NL"
        />
      </div>
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Grid",
  component: SheetGridHarness,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SheetGridHarness>;

export default meta;
type Story = StoryObj<typeof SheetGridHarness>;

/** 3,000 rows, windowed in both directions; the header row is frozen. */
export const Default: Story = {};

/** A small sheet with formulas and a bold totals row. */
export const Quarters: Story = { args: { sheetIndex: 1 } };

/** 20,000 rows: the window keeps the DOM small. */
export const LargeSheet: Story = { args: { rowCount: 20000 } };

/** Arrows move, Shift+arrow grows the range, Enter edits, Escape cancels. */
export const KeyboardEditing: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const first = canvas.getAllByRole("gridcell").find((el) => el.dataset.cell === "1:0")!;
    await userEvent.click(first);
    await expect(first).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    const moved = canvas.getAllByRole("gridcell").find((el) => el.dataset.cell === "2:1")!;
    await waitFor(() => expect(moved).toHaveFocus());
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await waitFor(() =>
      expect(
        canvas.getAllByRole("gridcell").filter((el) => el.getAttribute("aria-selected") === "true"),
      ).toHaveLength(2),
    );
    await userEvent.keyboard("{Enter}");
    const input = await canvas.findByRole("textbox", { name: "Edit categorie2" });
    await userEvent.type(input, "x{Escape}");
    await waitFor(() => expect(canvas.queryByRole("textbox")).toBeNull());
    await userEvent.keyboard("zuivel{Enter}");
    await waitFor(() =>
      expect(
        canvas.getAllByRole("gridcell").find((el) => el.dataset.cell === "2:1"),
      ).toHaveTextContent("zuivel"),
    );
  },
};
