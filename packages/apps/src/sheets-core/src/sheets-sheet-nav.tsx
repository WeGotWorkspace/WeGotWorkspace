import { useState, type KeyboardEvent } from "react";
import { CollectionSidebarRow } from "@/collection-sidebar/src/collection-sidebar-row";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { Input } from "@/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import type { Sheet } from "@/sheets-core/src/model/workbook-types";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import "./sheets-sheet-nav.css";

export type SheetsSheetNavProps = {
  sheets: readonly Pick<Sheet, "id" | "name" | "tabColor">[];
  activeSheetId: string;
  onSelect: (sheetId: string) => void;
  onAdd: () => void;
  onRename: (sheetId: string, name: string) => void;
  onMove: (sheetId: string, toIndex: number) => void;
  onDelete: (sheetId: string) => void;
  labels?: SheetsLabels;
};

/**
 * The workbook's sheets in the left sidebar (where Docs shows its outline): pick, add,
 * rename (F2 or the row menu), move up/down, delete after a confirm. Delete/Backspace on
 * a row asks to delete it; the last sheet cannot go.
 */
export function SheetsSheetNav({
  sheets,
  activeSheetId,
  onSelect,
  onAdd,
  onRename,
  onMove,
  onDelete,
  labels = sheetsLabels,
}: SheetsSheetNavProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleting = sheets.find((sheet) => sheet.id === deletingId);
  const canDelete = sheets.length > 1;

  const startRename = (sheet: Pick<Sheet, "id" | "name">) => {
    setDraft(sheet.name);
    setRenamingId(sheet.id);
  };
  const finishRename = (commit: boolean) => {
    const name = draft.trim();
    if (commit && renamingId && name) onRename(renamingId, name);
    setRenamingId(null);
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLLIElement>, sheet: Pick<Sheet, "id" | "name">) => {
    if (
      !(event.target instanceof HTMLElement) ||
      !event.target.matches(".collection-sidebar-row__select")
    )
      return;
    if (event.key === "F2") {
      event.preventDefault();
      startRename(sheet);
    } else if ((event.key === "Delete" || event.key === "Backspace") && canDelete) {
      event.preventDefault();
      setDeletingId(sheet.id);
    }
  };

  return (
    <>
      <SidebarSection title={labels.sheetsSection} onAdd={onAdd} addLabel={labels.addSheet}>
        {/* SidebarSection owns the <ul>: rows are its <li> children. */}
        {sheets.map((sheet, index) => {
          if (sheet.id === renamingId) {
            return (
              <li key={sheet.id} className="sheets-sheet-nav__rename">
                <Input
                  aria-label={labels.renameSheetField(sheet.name)}
                  // Rename opens on the user's own F2 or menu choice: the field takes focus.
                  autoFocus
                  value={draft}
                  onFocus={(event) => event.target.select()}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => finishRename(true)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") finishRename(true);
                    if (event.key === "Escape") finishRename(false);
                  }}
                />
              </li>
            );
          }
          const menuItems: DropdownMenuEntry[] = [
            { id: "rename", label: labels.renameSheet, onClick: () => startRename(sheet) },
            {
              id: "up",
              label: labels.moveSheetUp,
              disabled: index === 0,
              onClick: () => onMove(sheet.id, index - 1),
            },
            {
              id: "down",
              label: labels.moveSheetDown,
              disabled: index === sheets.length - 1,
              onClick: () => onMove(sheet.id, index + 1),
            },
            { type: "separator", id: "sep" },
            {
              id: "delete",
              label: labels.deleteSheet,
              severity: "danger",
              disabled: !canDelete,
              onClick: () => setDeletingId(sheet.id),
            },
          ];
          return (
            <CollectionSidebarRow
              key={sheet.id}
              blockName="sheets-sheet-nav__row"
              name={sheet.name}
              color={sheet.tabColor ?? ""}
              showColorDot
              selected={sheet.id === activeSheetId}
              onSelect={() => onSelect(sheet.id)}
              menuItems={menuItems}
              menuLabel={labels.sheetActions(sheet.name)}
              rootProps={{
                "aria-current": sheet.id === activeSheetId ? "page" : undefined,
                onKeyDown: (event) => onRowKeyDown(event, sheet),
              }}
            />
          );
        })}
      </SidebarSection>
      <AlertDialog
        open={deleting !== undefined}
        onOpenChange={(open) => !open && setDeletingId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleting ? labels.deleteSheetTitle(deleting.name) : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>{labels.deleteSheetDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleting) onDelete(deleting.id);
                setDeletingId(null);
              }}
            >
              {labels.deleteSheetConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
