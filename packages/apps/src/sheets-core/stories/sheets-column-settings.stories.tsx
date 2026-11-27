import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetsColumnSettings } from "@/sheets-core/src/sheets-column-settings";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function SheetsColumnSettingsHarness({ col = 3 }: { col?: number }) {
  const { source, sheet } = useMockSheetState(10);
  const column = sheet.columns[col]!;
  return (
    <SheetsStoryScope className="w-[24rem] p-4">
      <div className="flex flex-col">
        <SheetsColumnSettings
          column={column}
          hasHeader={sheet.header}
          onChange={(patch) => source.updateColumn(sheet.id, column.id, patch)}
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
