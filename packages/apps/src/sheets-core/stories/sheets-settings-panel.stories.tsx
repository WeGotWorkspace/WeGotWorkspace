import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import {
  setBookField,
  setFrozenRows,
  setSheetField,
  updateColumns,
  renameSheet,
} from "@/sheets-core/src/model/ops";
import { bookOf } from "@/sheets-core/src/model/workbook";
import { SheetsSettingsPanel } from "@/sheets-core/src/sheets-settings-panel";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

function SheetsSettingsPanelHarness({ col = 2 }: { col?: number }) {
  const { doc, view } = useMockSheetState(40);
  const book = bookOf(doc);
  return (
    <SheetsStoryScope className="h-[100dvh] w-[24rem]">
      <SheetsSettingsPanel
        meta={{
          title: text(book.get("name")) ?? "",
          description: text(book.get("description")),
          author: text(book.get("author")),
          locale: text(book.get("locale")),
        }}
        sheet={{
          name: view.name,
          ref: view.ref,
          frozenRows: Number(view.meta.get("frozen_rows") ?? 0),
          rowCount: view.rowIds.length,
          tabColor: text(view.meta.get("tab_color")),
        }}
        column={view.columns[col]}
        onChangeMeta={(patch) => {
          for (const [key, value] of Object.entries(patch))
            setBookField(doc, key === "title" ? "name" : key, value);
        }}
        onChangeSheet={(patch) => {
          if (patch.name !== undefined) setSheetField(doc, view.id, "name", patch.name);
          if (patch.ref !== undefined) renameSheet(doc, view.id, patch.ref);
          if (patch.frozenRows !== undefined) setFrozenRows({ doc, id: view.id }, patch.frozenRows);
          if ("tabColor" in patch) setSheetField(doc, view.id, "tab_color", patch.tabColor);
        }}
        onChangeColumn={(colId, patch) => updateColumns({ doc, id: view.id }, [colId], patch)}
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

/** Workbook, sheet and the "prijs" currency column (decimals, currency, minimum). */
export const Default: Story = {};

/** A date column: date style instead of decimals. */
export const DateColumn: Story = { args: { col: 6 } };

/** A text column with a list of allowed values and a pattern. */
export const TextColumn: Story = { args: { col: 1 } };

/** Frozen rows autosave to the sheet (shared, in the file as `frozen_rows`). */
export const FrozenRows: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByRole("spinbutton", { name: "Frozen rows" });
    await expect(field).toHaveValue(1);
    await userEvent.clear(field);
    await userEvent.type(field, "3{Enter}");
    await waitFor(() => expect(field).toHaveValue(3));
  },
};
