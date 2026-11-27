import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { FormulaBar } from "@/sheets-core/src/grid/formula-bar";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function FormulaBarHarness() {
  const { sheet, selection, editor, returnToGrid } = useMockSheetState(30);
  const { active } = selection.selection;
  return (
    <SheetsStoryScope className="p-6">
      <FormulaBar
        sheet={sheet}
        selection={selection}
        editor={editor}
        onReturnToGrid={returnToGrid}
      />
      <p className="mt-3 text-sm" data-testid="cell-value">
        {sheet.rows[active.row - 1]?.[active.col]}
      </p>
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Formula bar",
  component: FormulaBarHarness,
} satisfies Meta<typeof FormulaBarHarness>;

export default meta;
type Story = StoryObj<typeof FormulaBarHarness>;

/** Name box (product1) and the raw contents of the active cell. */
export const Default: Story = {};

/** Go to a cell by name, then edit its formula. */
export const GoToAndEdit: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const name = canvas.getByRole("textbox", { name: "Cell name" });
    await userEvent.clear(name);
    await userEvent.type(name, "totaal4{Enter}");
    const contents = canvas.getByRole("textbox", { name: "Cell contents" });
    await waitFor(() => expect(contents).toHaveValue("=prijs4*aantal4*(1+btw4)"));
    await userEvent.clear(contents);
    await userEvent.type(contents, "=prijs4*aantal4{Enter}");
    await waitFor(() => expect(name).toHaveValue("totaal5"));
    await userEvent.clear(name);
    await userEvent.type(name, "totaal4{Enter}");
    await waitFor(() =>
      expect(canvas.getByTestId("cell-value")).toHaveTextContent("=prijs4*aantal4"),
    );
  },
};
