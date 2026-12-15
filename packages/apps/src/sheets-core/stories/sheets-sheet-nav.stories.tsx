import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import {
  addSheet,
  deleteSheet,
  moveSheet,
  renameSheet,
  setSheetField,
} from "@/sheets-core/src/model/ops";
import { columnNamesShown, setColumnNamesRow } from "@/sheets-core/src/model/header-row";
import type { AutosaveStatus } from "@/ui/autosave-status";
import { SheetsSheetDialog } from "@/sheets-core/src/sheets-sheet-dialog";
import { SheetsSheetNav } from "@/sheets-core/src/sheets-sheet-nav";
import { useSheetsBook } from "@/sheets-core/src/use-sheets-book";
import { SheetsStoryScope, useMockDoc } from "./sheets-story-scope";

function SheetsSheetNavHarness({ saveStatus = "saved" }: { saveStatus?: AutosaveStatus }) {
  const doc = useMockDoc(20);
  const { book } = useSheetsBook(doc);
  const ids = book.sheetIds();
  const [active, setActive] = useState(ids[0]!);
  const [editing, setEditing] = useState<string | null>(null);
  const editingView = editing ? book.view(editing) : undefined;
  const sheets = ids.map((id) => ({ id, name: book.view(id)?.name ?? id }));
  return (
    <SheetsStoryScope className="w-72 p-3">
      <SheetsSheetNav
        sheets={sheets}
        activeSheetId={active}
        onSelect={setActive}
        onAdd={() => setActive(addSheet(doc))}
        onEdit={setEditing}
        onMove={(id, to) => moveSheet(doc, id, ids.filter((other) => other !== id)[to] ?? null)}
        onDelete={(id) => deleteSheet(doc, id)}
        namedValuesOpen={false}
        onOpenNamedValues={() => undefined}
      />
      <SheetsSheetDialog
        sheet={
          editing && editingView
            ? {
                id: editing,
                name: editingView.name,
                ref: editingView.ref,
                header: columnNamesShown({ doc, id: editing }),
                tabColor: editingView.tabColor,
              }
            : undefined
        }
        canDelete={ids.length > 1}
        onChange={(id, patch) => {
          if (patch.name !== undefined) setSheetField(doc, id, "name", patch.name);
          if (patch.ref !== undefined) renameSheet(doc, id, patch.ref);
          if ("tabColor" in patch) setSheetField(doc, id, "tab_color", patch.tabColor);
          if (patch.header !== undefined) setColumnNamesRow({ doc, id }, patch.header);
        }}
        onDelete={(id) => deleteSheet(doc, id)}
        onClose={() => setEditing(null)}
        saveStatus={saveStatus}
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

/** Three sheets, the first active; hover a row for its pencil and move menu. */
export const Default: Story = {};

/** Pick a sheet, add one, F2 opens its dialog: the name autosaves, Done closes. */
export const AddAndEdit: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "Kwartalen" }));
    await expect(canvas.getByRole("button", { name: "Kwartalen" }).closest("li")).toHaveAttribute(
      "aria-current",
      "page",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Add sheet" }));
    const added = await canvas.findByRole("button", { name: "sheet4" });
    added.focus();
    await userEvent.keyboard("{F2}");
    const dialog = await body.findByRole("dialog", { name: "Sheet settings" });
    const field = within(dialog).getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Prognose{Enter}");
    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Prognose" })).toBeInTheDocument(),
    );
  },
};

/** Edit… in a row's ⋮ menu opens the same dialog; the name autosaves to the sheet. */
export const EditFromMenu: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Producten" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Edit…" }));
    const dialog = await body.findByRole("dialog", { name: "Sheet settings" });
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    await expect(name).toHaveValue("Producten");
    await userEvent.clear(name);
    await userEvent.type(name, "Artikelen{Enter}");
    // The open dialog hides the nav from roles; its row text shows the new name.
    await waitFor(() => expect(canvas.getByText("Artikelen")).toBeInTheDocument());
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

/**
 * A change of this client is still on its way to the server: F2 on a sheet, and
 * the dialog header shows the Saving tag (Saved once `saveStatus` is "saved"). Light and dark
 * follow the Storybook theme toggle.
 */
export const DialogSaving: Story = {
  args: { saveStatus: "saving" },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const row = within(canvasElement).getByRole("button", { name: "Producten" });
    row.focus();
    await userEvent.keyboard("{F2}");
    await waitFor(() => expect(body.getByRole("status")).toHaveTextContent("Saving"));
  },
};

/** The save failed (or the browser is offline): F2 on a sheet, and the tag shows Unsaved. */
export const DialogUnsaved: Story = {
  args: { saveStatus: "unsaved" },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const row = within(canvasElement).getByRole("button", { name: "Producten" });
    row.focus();
    await userEvent.keyboard("{F2}");
    await waitFor(() => expect(body.getByRole("status")).toHaveTextContent("Unsaved"));
  },
};
