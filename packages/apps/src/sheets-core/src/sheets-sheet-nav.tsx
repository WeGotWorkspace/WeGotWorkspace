import { useState, type CSSProperties, type KeyboardEvent } from "react";
import { BookA, EyeOff, Sheet } from "lucide-react";
import { CollectionSidebarRow } from "@/collection-sidebar/src/collection-sidebar-row";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { SheetsDeleteSheetDialog } from "@/sheets-core/src/sheets-delete-sheet-dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import "./sheets-sheet-nav.css";

export type SheetsNavItem = { id: string; name: string; tabColor?: string };

export type SheetsSheetNavProps = {
  sheets: readonly SheetsNavItem[];
  activeSheetId: string;
  onSelect: (sheetId: string) => void;
  /** "+" on the section: opens the new-sheet dialog (nothing is made until Create). */
  onAdd: () => void;
  /** "Edit" in the row menu (or F2): opens the sheet dialog. */
  onEdit: (sheetId: string) => void;
  onMove: (sheetId: string, toIndex: number) => void;
  onDelete: (sheetId: string) => void;
  /** Sheets that are hidden: listed apart, with a way to show them again. */
  hiddenSheets?: readonly SheetsNavItem[];
  onHide?: (sheetId: string) => void;
  onShow?: (sheetId: string) => void;
  /** View or comment rights: the sheets can be opened, not added, edited, moved or deleted. */
  readOnly?: boolean;
  /** The definitions page is open (no sheet is then the current one). */
  namedValuesOpen: boolean;
  onOpenNamedValues: () => void;
  labels?: SheetsLabels;
};

/**
 * The spreadsheet's sheets in the left sidebar (where Docs shows its outline): pick, add
 * (a dialog first), and from the row's "…" menu edit (or F2), move up and move down. Delete/Backspace on a row asks to delete it; the last sheet cannot go.
 */
export function SheetsSheetNav({
  sheets,
  activeSheetId,
  onSelect,
  onAdd,
  onEdit,
  onMove,
  onDelete,
  hiddenSheets = [],
  onHide,
  onShow,
  readOnly = false,
  namedValuesOpen,
  onOpenNamedValues,
  labels = sheetsLabels,
}: SheetsSheetNavProps) {
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleting = sheets.find((sheet) => sheet.id === deletingId);
  const canDelete = sheets.length > 1;

  const onRowKeyDown = (event: KeyboardEvent<HTMLLIElement>, sheet: SheetsNavItem) => {
    if (
      readOnly ||
      !(event.target instanceof HTMLElement) ||
      !event.target.matches(".collection-sidebar-row__select")
    )
      return;
    if (event.key === "F2") {
      event.preventDefault();
      onEdit(sheet.id);
    } else if ((event.key === "Delete" || event.key === "Backspace") && canDelete) {
      event.preventDefault();
      setDeletingId(sheet.id);
    }
  };

  return (
    <>
      <SidebarSection
        title={labels.sheetsSection}
        onAdd={readOnly ? undefined : onAdd}
        addLabel={labels.addSheet}
      >
        {/* SidebarSection owns the <ul>: rows are its <li> children. */}
        {sheets.map((sheet, index) => {
          const menuItems: DropdownMenuEntry[] = [
            { id: "edit", label: labels.editSheetMenu, onClick: () => onEdit(sheet.id) },
            { type: "separator", id: "sep" },
            ...(onHide
              ? ([
                  {
                    id: "hide",
                    label: labels.hideSheet,
                    // The last visible sheet cannot be hidden.
                    disabled: sheets.length < 2,
                    onClick: () => onHide(sheet.id),
                  },
                ] satisfies DropdownMenuEntry[])
              : []),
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
          ];
          return (
            <CollectionSidebarRow
              key={sheet.id}
              blockName="sheets-sheet-nav__row"
              name={sheet.name}
              color=""
              leading={
                <Sheet
                  className="size-3.5 sheets-sheet-nav__icon"
                  style={
                    sheet.tabColor
                      ? ({ "--tab-color": sheet.tabColor } as CSSProperties)
                      : undefined
                  }
                  data-tab-color={sheet.tabColor}
                />
              }
              selected={!namedValuesOpen && sheet.id === activeSheetId}
              onSelect={() => onSelect(sheet.id)}
              menuItems={readOnly ? undefined : menuItems}
              menuLabel={labels.sheetActions(sheet.name)}
              rootProps={{
                "aria-current": !namedValuesOpen && sheet.id === activeSheetId ? "page" : undefined,
                onKeyDown: (event) => onRowKeyDown(event, sheet),
              }}
            />
          );
        })}
      </SidebarSection>
      {hiddenSheets.length > 0 ? (
        <SidebarSection title={labels.hiddenSheetsSection}>
          {hiddenSheets.map((sheet) => (
            <CollectionSidebarRow
              key={sheet.id}
              blockName="sheets-sheet-nav__row"
              name={sheet.name}
              color=""
              leading={<EyeOff className="size-3.5" />}
              selected={false}
              onSelect={readOnly ? undefined : () => onShow?.(sheet.id)}
              menuItems={
                readOnly
                  ? undefined
                  : [{ id: "show", label: labels.showSheet, onClick: () => onShow?.(sheet.id) }]
              }
              menuLabel={labels.sheetActions(sheet.name)}
            />
          ))}
        </SidebarSection>
      ) : null}
      {/* Spreadsheet-wide pages under the sheets; they open in the main area. */}
      <SidebarSection
        title={labels.spreadsheetSection}
        items={[
          {
            label: labels.panelConstants,
            icon: <BookA className="size-3.5" />,
            selected: namedValuesOpen,
            "aria-current": namedValuesOpen ? "page" : undefined,
            onClick: onOpenNamedValues,
          },
        ]}
      />
      <SheetsDeleteSheetDialog
        sheetName={deleting?.name}
        onCancel={() => setDeletingId(null)}
        onConfirm={() => {
          if (deleting) onDelete(deleting.id);
          setDeletingId(null);
        }}
        labels={labels}
      />
    </>
  );
}
