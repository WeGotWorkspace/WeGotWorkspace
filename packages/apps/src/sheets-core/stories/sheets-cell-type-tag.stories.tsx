import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { SheetsCellTypeTag } from "@/sheets-core/src/sheets-cell-type-tag";
import type { SheetsFormatState } from "@/sheets-core/src/use-sheets-commands";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function Harness({ own = false, formula }: { own?: boolean; formula?: string }) {
  const { state, commands } = useMockSheetState(10, 0, { r: 1, c: 2 });
  const shown: SheetsFormatState = { ...state, ownType: own, sourceFormula: formula };
  return (
    <SheetsStoryScope className="p-6">
      <div className="flex justify-end gap-2">
        <SheetsCellTypeTag state={shown} commands={commands} />
      </div>
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Cell type tag",
  component: Harness,
  parameters: { routerPath: "/sheets" },
} satisfies Meta<typeof Harness>;

export default meta;
type Story = StoryObj<typeof Harness>;

/** The footer chip names the active cell's type. */
export const ColumnType: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByTestId("sheets-cell-type")).toBeInTheDocument();
  },
};

/** A type of its own says so, and the menu offers the way back to the column's type. */
export const OwnType: Story = {
  args: { own: true },
  play: async ({ canvasElement }) => {
    const chip = within(canvasElement).getByTestId("sheets-cell-type");
    await expect(chip).toHaveTextContent("(this cell)");
    await userEvent.click(chip);
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByText("Same as the column")).toBeInTheDocument();
  },
};

/** A formula Sheets cannot run: the cell keeps its last value, the menu shows the original. */
export const UnsupportedFormula: Story = {
  args: { formula: "=GOOGLETRANSLATE(A3)" },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByTestId("sheets-lost-formula"));
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByText("=GOOGLETRANSLATE(A3)")).toBeInTheDocument();
  },
};
