import { SidebarPanel } from "@/sidebar-panel/src/sidebar-panel";
import type { ColumnPatch } from "@/sheets-core/src/model/ops";
import type { SheetColumn } from "@/sheets-core/src/model/view";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsColumnSettings } from "./sheets-column-settings";
import "./sheets-settings-panel.css";

export type SheetsSettingsPanelProps = {
  /** Column of the active cell. */
  column: SheetColumn | undefined;
  onChangeColumn: (colId: string, patch: ColumnPatch) => void;
  /** Every column ref on the sheet, to keep a renamed ref unique. */
  columnRefs: readonly string[];
  onRenameColumn: (colId: string, ref: string) => void;
  onClose: () => void;
  /** Names of the lists in Values & Lists, for Allowed values. */
  lists?: readonly string[];
  labels?: SheetsLabels;
};

/**
 * The selected column's settings (name, type, format, validation) in the right-hand panel
 * where Docs keeps its review cards. The spreadsheet is renamed from the header, sheet
 * settings open from the sheet list, definitions have their own page. Changes autosave.
 */
export function SheetsSettingsPanel({
  column,
  onChangeColumn,
  columnRefs,
  onRenameColumn,
  onClose,
  lists,
  labels = sheetsLabels,
}: SheetsSettingsPanelProps) {
  return (
    <SidebarPanel
      className="sheets-settings-panel"
      ariaLabel={labels.settingsTitle}
      title={labels.settingsTitle}
      closeLabel={labels.closeSettings}
      onClose={onClose}
      listClassName="sheets-settings-panel__list"
    >
      {column ? (
        <SheetsColumnSettings
          column={column}
          onChange={(patch) => onChangeColumn(column.colId, patch)}
          otherRefs={columnRefs.filter((ref) => ref !== column.ref)}
          onRename={(ref) => onRenameColumn(column.colId, ref)}
          lists={lists}
          labels={labels}
        />
      ) : (
        <p className="sheets-settings-panel__empty">{labels.noColumn}</p>
      )}
    </SidebarPanel>
  );
}
