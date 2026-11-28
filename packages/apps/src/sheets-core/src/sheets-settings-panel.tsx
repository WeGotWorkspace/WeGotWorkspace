import { BookOpen, Table2 } from "lucide-react";
import { SidebarPanel } from "@/sidebar-panel/src/sidebar-panel";
import type { ColumnPatch } from "@/sheets-core/src/model/ops";
import type { SheetColumn } from "@/sheets-core/src/model/view";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsColumnSettings } from "./sheets-column-settings";
import { SettingsSectionRow, SettingsSelectRow, SettingsTextRow } from "./sheets-settings-fields";
import "./sheets-settings-panel.css";

/** Top-level frontmatter the panel edits (spec §3.1; the workbook title is `name`). */
export type WorkbookMeta = {
  title: string;
  description?: string;
  author?: string;
  locale?: string;
};
export type SheetSettings = {
  name: string;
  ref: string;
  frozenRows: number;
  rowCount: number;
  tabColor?: string;
};
export type SheetSettingsPatch = {
  name?: string;
  ref?: string;
  frozenRows?: number;
  tabColor?: string | undefined;
};

export type SheetsSettingsPanelProps = {
  meta: WorkbookMeta;
  sheet: SheetSettings;
  /** Column of the active cell; its settings show at the bottom. */
  column: SheetColumn | undefined;
  onChangeMeta: (patch: Partial<WorkbookMeta>) => void;
  onChangeSheet: (patch: SheetSettingsPatch) => void;
  onChangeColumn: (colId: string, patch: ColumnPatch) => void;
  onClose: () => void;
  labels?: SheetsLabels;
};

const TAB_COLORS = [
  { value: "none", label: "None" },
  { value: "#16853b", label: "Green" },
  { value: "#0045ff", label: "Blue" },
  { value: "#962fa8", label: "Purple" },
  { value: "#d9480f", label: "Orange" },
  { value: "#c2255c", label: "Pink" },
  { value: "#5c5f66", label: "Grey" },
] as const;

/**
 * Everything from the YCSV frontmatter, in the right-hand panel where Docs keeps its
 * review cards: the workbook (title, description, author, locale), the active sheet
 * (name, ref, frozen rows, colour) and the selected column (type, format,
 * validation). Changes autosave.
 */
export function SheetsSettingsPanel({
  meta,
  sheet,
  column,
  onChangeMeta,
  onChangeSheet,
  onChangeColumn,
  onClose,
  labels = sheetsLabels,
}: SheetsSettingsPanelProps) {
  const frozenMax = sheet.rowCount;
  return (
    <SidebarPanel
      className="sheets-settings-panel"
      ariaLabel={labels.settingsTitle}
      title={labels.settingsTitle}
      closeLabel={labels.closeSettings}
      onClose={onClose}
      listClassName="sheets-settings-panel__list"
    >
      <SettingsSectionRow label={labels.workbookSection} icon={<BookOpen aria-hidden />} />
      <SettingsTextRow
        label={labels.title}
        description={labels.titleDescription}
        value={meta.title}
        onCommit={(title) => title.trim() && onChangeMeta({ title: title.trim() })}
      />
      <SettingsTextRow
        label={labels.description}
        value={meta.description ?? ""}
        onCommit={(description) => onChangeMeta({ description: description || undefined })}
      />
      <SettingsTextRow
        label={labels.author}
        value={meta.author ?? ""}
        onCommit={(author) => onChangeMeta({ author: author || undefined })}
      />
      <SettingsTextRow
        label={labels.locale}
        description={labels.localeDescription}
        value={meta.locale ?? ""}
        placeholder="nl-NL"
        onCommit={(locale) => onChangeMeta({ locale: locale.trim() || undefined })}
      />

      <SettingsSectionRow label={labels.sheetSection} icon={<Table2 aria-hidden />} />
      <SettingsTextRow
        label={labels.sheetName}
        value={sheet.name}
        onCommit={(name) => name.trim() && onChangeSheet({ name: name.trim() })}
      />
      <SettingsTextRow
        label={labels.sheetRef}
        description={labels.sheetRefDescription}
        value={sheet.ref}
        onCommit={(ref) => ref.trim() && onChangeSheet({ ref: ref.trim() })}
      />
      <SettingsTextRow
        label={labels.frozenRows}
        description={labels.frozenRowsDescription}
        type="number"
        value={String(sheet.frozenRows)}
        onCommit={(text) => {
          const rows = Math.round(Number(text));
          if (Number.isFinite(rows))
            onChangeSheet({ frozenRows: Math.max(0, Math.min(frozenMax, rows)) });
        }}
      />
      <SettingsSelectRow
        label={labels.tabColor}
        value={sheet.tabColor ?? "none"}
        options={TAB_COLORS}
        onChange={(value) => onChangeSheet({ tabColor: value === "none" ? undefined : value })}
      />

      {column ? (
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
