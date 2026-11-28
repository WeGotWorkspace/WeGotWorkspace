import { Columns3, Variable } from "lucide-react";
import { SidebarPanel } from "@/sidebar-panel/src/sidebar-panel";
import type { ColumnPatch } from "@/sheets-core/src/model/ops";
import type { SheetColumn } from "@/sheets-core/src/model/view";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsColumnSettings } from "./sheets-column-settings";
import { SheetsConstants, type SheetsConstantsProps } from "./sheets-constants";
import "./sheets-settings-panel.css";

export type SheetsPanelMode = "column" | "constants";

export type SheetsSettingsPanelProps = {
  /** Column settings or constants (the segmented switch in the panel header). */
  mode: SheetsPanelMode;
  onModeChange: (mode: SheetsPanelMode) => void;
  /** Column of the active cell. */
  column: SheetColumn | undefined;
  onChangeColumn: (colId: string, patch: ColumnPatch) => void;
  constants: Omit<SheetsConstantsProps, "labels">;
  onClose: () => void;
  labels?: SheetsLabels;
};

/**
 * The selected column's settings (name, type, format, validation) in the right-hand panel
 * where Docs keeps its review cards. The workbook name is renamed from the header, sheet
 * settings open from the pencil in the sheet list. Changes autosave.
 */
export function SheetsSettingsPanel({
  mode,
  onModeChange,
  constants,
  column,
  onChangeColumn,
  onClose,
  labels = sheetsLabels,
}: SheetsSettingsPanelProps) {
  return (
    <SidebarPanel
      className="sheets-settings-panel"
      ariaLabel={mode === "column" ? labels.settingsTitle : labels.constantsTitle}
      title={mode === "column" ? labels.settingsTitle : labels.constantsTitle}
      closeLabel={labels.closeSettings}
      onClose={onClose}
      listClassName="sheets-settings-panel__list"
      filter={{
        value: mode,
        onChange: onModeChange,
        ariaLabel: labels.panelSwitchAria,
        options: [
          {
            value: "column",
            label: labels.panelColumn,
            icon: <Columns3 className="size-4" aria-hidden />,
          },
          {
            value: "constants",
            label: labels.panelConstants,
            icon: <Variable className="size-4" aria-hidden />,
          },
        ],
      }}
    >
      {mode === "constants" ? (
        <SheetsConstants {...constants} labels={labels} />
      ) : column ? (
        <SheetsColumnSettings
          column={column}
          onChange={(patch) => onChangeColumn(column.colId, patch)}
          labels={labels}
        />
      ) : (
        <p className="sheets-settings-panel__empty">{labels.noColumn}</p>
      )}
    </SidebarPanel>
  );
}
