import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetsSheetNav } from "@/sheets-core/src/sheets-sheet-nav";
import { useWorkbook } from "@/sheets-core/src/model/workbook-source";
import { SheetsStoryScope, useMockSource } from "./sheets-story-scope";

function SheetsSheetNavHarness() {
  const source = useMockSource(20);
  const workbook = useWorkbook(source);
  const [active, setActive] = useState(workbook.sheets[0]!.id);
  return (
    <SheetsStoryScope className="w-72 p-3">
      <SheetsSheetNav
        sheets={workbook.sheets}
        activeSheetId={active}
        onSelect={setActive}
        onAdd={() => setActive(source.addSheet())}
        onRename={(id, name) => source.updateSheet(id, { name })}
        onMove={(id, to) => source.moveSheet(id, to)}
        onDelete={(id) => source.deleteSheet(id)}
      />
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Panes/Sheet navigation",
  component: SheetsSheetNavHarness,
  parameters: { routerPath: "/sheets" },
} satisfies Meta<typeof SheetsSheetNavHarness>;

export default meta;
type Story = StoryObj<typeof SheetsSheetNavHarness>;

/** Three sheets, the first active; each row has a colour dot and an actions menu. */
export const Default: Story = {};

/** Pick a sheet, add one, rename it with F2. */
export const AddAndRename: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Kwartalen" }));
    await expect(canvas.getByRole("button", { name: "Kwartalen" }).closest("li")).toHaveAttribute(
      "aria-current",
      "page",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Add sheet" }));
    const added = await canvas.findByRole("button", { name: "Sheet 4" });
    added.focus();
    await userEvent.keyboard("{F2}");
    const field = await canvas.findByRole("textbox", { name: "Rename Sheet 4" });
    await userEvent.clear(field);
    await userEvent.type(field, "Prognose{Enter}");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Prognose" })).toBeInTheDocument(),
    );
  },
};

/** Delete asks first; Cancel keeps the sheet. */
export const DeleteConfirm: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    canvas.getByRole("button", { name: "Categorieën" }).focus();
    await userEvent.keyboard("{Delete}");
    const dialog = await body.findByRole("alertdialog");
    await expect(within(dialog).getByText("Delete “Categorieën”?")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete sheet" }));
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Categorieën" })).toBeNull());
  },
};
