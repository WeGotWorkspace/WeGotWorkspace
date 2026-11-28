import type { Meta, StoryObj } from "@storybook/react-vite";
import { renameColumn, updateColumns } from "@/sheets-core/src/model/ops";
import { SheetsSettingsPanel } from "@/sheets-core/src/sheets-settings-panel";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function SheetsSettingsPanelHarness({ col = 2 }: { col?: number }) {
  const { doc, view } = useMockSheetState(40);
  return (
    <SheetsStoryScope className="h-[100dvh] w-[24rem]">
      <SheetsSettingsPanel
        column={view.columns[col]}
        onChangeColumn={(colId, patch) => updateColumns({ doc, id: view.id }, [colId], patch)}
        columnRefs={view.columns.map((c) => c.ref)}
        onRenameColumn={(colId, ref) => renameColumn({ doc, id: view.id }, colId, ref)}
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

/** The "prijs" currency column: decimals, currency, minimum. */
export const Default: Story = {};

/** A date column: date style instead of decimals. */
export const DateColumn: Story = { args: { col: 6 } };

/** A text column with a list of allowed values and a pattern. */
export const TextColumn: Story = { args: { col: 1 } };
