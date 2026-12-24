import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { renameColumn, updateColumns } from "@/sheets-core/src/model/ops";
import { SheetsColumnSettings } from "@/sheets-core/src/sheets-column-settings";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function SheetsColumnSettingsHarness({ col = 3, lists = [] }: { col?: number; lists?: string[] }) {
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
          lists={lists}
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

/** "categorie": custom allowed values; pick a list, or edit the values in the dialog. */
export const AllowedValues: Story = {
  args: { col: 1, lists: ["categorieën"] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("combobox", { name: "Allowed values" });
    await expect(trigger).toHaveTextContent("groente, zuivel, voorraad, …");
    await userEvent.click(trigger);
    await expect(await body.findByRole("option", { name: "categorieën" })).toBeInTheDocument();
    await userEvent.click(await body.findByRole("option", { name: "Edit custom values…" }));
    const field = await body.findByRole("textbox", { name: "Values" });
    await userEvent.clear(field);
    await userEvent.type(field, "groente, zuivel,  groente , kaas");
    await expect(body.getByText("3 values")).toBeInTheDocument();
    await userEvent.click(body.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(trigger).toHaveTextContent("groente, zuivel, kaas"));
  },
};
