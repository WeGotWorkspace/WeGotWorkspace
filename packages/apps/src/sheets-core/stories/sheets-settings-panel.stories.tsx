import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetsSettingsPanel } from "@/sheets-core/src/sheets-settings-panel";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function SheetsSettingsPanelHarness({ col = 2 }: { col?: number }) {
  const { source, workbook, sheet } = useMockSheetState(40);
  return (
    <SheetsStoryScope className="h-[100dvh] w-[24rem]">
      <SheetsSettingsPanel
        meta={workbook.meta}
        sheet={sheet}
        column={sheet.columns[col]}
        onChangeMeta={(patch) => source.updateMeta(patch)}
        onChangeSheet={(patch) => source.updateSheet(sheet.id, patch)}
        onChangeColumn={(colId, patch) => source.updateColumn(sheet.id, colId, patch)}
        onClose={() => undefined}
      />
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Panes/Settings panel",
  component: SheetsSettingsPanelHarness,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SheetsSettingsPanelHarness>;

export default meta;
type Story = StoryObj<typeof SheetsSettingsPanelHarness>;

/** Workbook, sheet and the "prijs" currency column (decimals, currency, min). */
export const Default: Story = {};

/** A date column: date style instead of decimals. */
export const DateColumn: Story = { args: { col: 6 } };

/** A text column with a list of allowed values and a pattern. */
export const TextColumn: Story = { args: { col: 1 } };

/** Turning the header row off moves the names into row 1 and the columns become letters. */
export const ToggleHeader: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const header = canvas.getByRole("switch", { name: "First row is a header" });
    await expect(header).toHaveAttribute("aria-checked", "true");
    await userEvent.click(header);
    await waitFor(() => expect(header).toHaveAttribute("aria-checked", "false"));
    await expect(canvas.getByText("Column “C”")).toBeInTheDocument();
  },
};
