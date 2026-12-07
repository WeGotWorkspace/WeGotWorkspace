import { describe, expect, it } from "vitest";
import { defaultNotesLabels, notesNotebookDialogLabelsFrom } from "@/notes-core/src/notes-labels";

describe("notes create-collection labels", () => {
  it("matches Tasks/Calendar overflow copy for create notebook", () => {
    expect(defaultNotesLabels.addNotebook).toBe("Create notebook");
    expect(defaultNotesLabels.newNoteMenu).toBe("More create options");
    expect(defaultNotesLabels.newNotebookTitle).toBe("New notebook");
  });

  it("matches Tasks/Calendar owned vs shared section headings", () => {
    expect(defaultNotesLabels.sectionNotebooks).toBe("Notebooks");
    expect(defaultNotesLabels.sidebarSharedWithMe).toBe("Shared with me");
    expect(defaultNotesLabels.sectionSharedNotebooks).toBe("Shared with me");
  });
});

describe("notes item collection copy", () => {
  it("uses items for list counts and empty states", () => {
    expect(defaultNotesLabels.sidebarAllItems).toBe("All Items");
    expect(defaultNotesLabels.listItems(1)).toBe("1 Items");
    expect(defaultNotesLabels.listItems(3)).toBe("3 Items");
    expect(defaultNotesLabels.emptyList).toBe("No items");
    expect(defaultNotesLabels.dialogDeleteItemsTitle(1)).toBe("Delete 1 item?");
    expect(defaultNotesLabels.dialogDeleteItemsTitle(2)).toBe("Delete 2 items?");
  });
});

describe("notes move-notebook confirm copy", () => {
  it("mirrors Contacts address-book move confirm tone", () => {
    expect(defaultNotesLabels.toolbarMoveToNotebook).toBe("Change notebook");
    expect(defaultNotesLabels.moveNotesTitle(1)).toBe("Move note?");
    expect(defaultNotesLabels.moveNoteConfirm).toBe("Move");
    expect(defaultNotesLabels.moveNotesDescription(1, "Work")).toBe("Move this note to “Work”?");
  });
});

describe("notes notebook toasts", () => {
  it("does not reuse Note saved for notebook actions", () => {
    expect(defaultNotesLabels.toastSaved).toBe("Note saved");
    expect(defaultNotesLabels.toastNotebookCreated).toBe("Notebook created");
    expect(defaultNotesLabels.toastNotebookUpdated).toBe("Notebook updated");
    expect(defaultNotesLabels.toastNotebookDeleted("Ideas")).toBe("Notebook “Ideas” deleted");
    expect(defaultNotesLabels.toastNotebookShareRemoved).toBe("Notebook removed");
  });
});

describe("notesNotebookDialogLabelsFrom", () => {
  it("maps notebook copy onto the shared collection dialog", () => {
    const labels = notesNotebookDialogLabelsFrom(defaultNotesLabels);
    expect(labels.createTitle).toBe("New notebook");
    expect(labels.editTitle).toBe("Edit notebook");
    expect(labels.shareListSectionTitle).toBe(defaultNotesLabels.shareNotebookTitle);
    expect(labels.deleteList).toBe("Delete notebook");
    expect(labels.deleteListConfirmTitle).toBe("Delete notebook?");
    expect(labels.delete).toBe(defaultNotesLabels.dialogDelete);
  });
});
