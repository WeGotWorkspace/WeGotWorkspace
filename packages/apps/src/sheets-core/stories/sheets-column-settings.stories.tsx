import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { renameColumn, updateColumns } from "@/sheets-core/src/model/ops";
import { SheetsColumnSettings } from "@/sheets-core/src/sheets-column-settings";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function SheetsColumnSettingsHarness({ col = 3 }: { col?: number }) {
  const { doc, view } = useMockSheetState(10);
  const column = view.columns[col]!;
  return (
    <SheetsStoryScope className="w-[24rem] p-4">
      <div className="flex flex-col">
        <SheetsColumnSettings
          column={column}
          onChange={(patch) => updateColumns({ doc, id: view.id }, [column.colId], patch)}
          otherRefs={view.columns.filter((c) => c !== column).map((c) => c.ref)}
          onRename={(ref) => renameColumn({ doc, id: view.id }, column.colId, ref)}
        />
      </div>
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Panes/Column settings",
  component: SheetsColumnSettingsHarness,
} satisfies Meta<typeof SheetsColumnSettingsHarness>;

export default meta;
type Story = StoryObj<typeof SheetsColumnSettingsHarness>;

/** "aantal": a whole-number column with a minimum. */
export const Default: Story = {};

/** "btw": a percent column. */
export const Percent: Story = { args: { col: 4 } };

/** Change the type to currency: the currency row appears. */
export const ChangeType: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("combobox", { name: "Type" }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("option", { name: "Currency" }));
    await waitFor(() =>
      expect(canvas.getByRole("combobox", { name: "Currency" })).toBeInTheDocument(),
    );
  },
};
