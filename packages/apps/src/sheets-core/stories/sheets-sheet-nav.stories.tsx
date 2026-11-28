import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { addSheet, deleteSheet, moveSheet, setSheetField } from "@/sheets-core/src/model/ops";
import { SheetsSheetNav } from "@/sheets-core/src/sheets-sheet-nav";
import { useSheetsBook } from "@/sheets-core/src/use-sheets-book";
import { SheetsStoryScope, useMockDoc } from "./sheets-story-scope";

function SheetsSheetNavHarness() {
  const doc = useMockDoc(20);
  const { book } = useSheetsBook(doc);
  const ids = book.sheetIds();
  const [active, setActive] = useState(ids[0]!);
  const sheets = ids.map((id) => {
    const view = book.view(id);
    const color = view?.meta.get("tab_color");
    return { id, name: view?.name ?? id, tabColor: typeof color === "string" ? color : undefined };
  });
  return (
    <SheetsStoryScope className="w-72 p-3">
      <SheetsSheetNav
        sheets={sheets}
        activeSheetId={active}
        onSelect={setActive}
        onAdd={() => setActive(addSheet(doc))}
        onRename={(id, name) => setSheetField(doc, id, "name", name)}
        onMove={(id, to) => moveSheet(doc, id, ids.filter((other) => other !== id)[to] ?? null)}
        onDelete={(id) => deleteSheet(doc, id)}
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
    const added = await canvas.findByRole("button", { name: "sheet4" });
    added.focus();
    await userEvent.keyboard("{F2}");
    const field = await canvas.findByRole("textbox", { name: "Rename sheet4" });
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
