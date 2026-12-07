import { useState } from "react";
import { Button } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { SheetsDeleteSheetDialog } from "@/sheets-core/src/sheets-delete-sheet-dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { ColorSwatchTrigger } from "@/ui/color-swatch-trigger";
import { FieldLabelRow } from "@/ui/field-label-row";
import { SwatchColorPicker } from "@/ui/swatch-color-picker";
import { SHEETS_COLOR_COLUMNS, SHEETS_COLORS } from "./sheets-colors";
import { SettingsSwitchRow, SettingsTextRow } from "./sheets-settings-fields";

export type SheetSettings = {
  id: string;
  name: string;
  ref: string;
  /** Row 1 holds the column names (YCSV `header`, #2491). */
  header: boolean;
  /** Tab colour as `#rrggbb` (YCSV §3.2 `tab_color`); undefined = none. */
  tabColor?: string;
};
export type SheetSettingsPatch = {
  name?: string;
  ref?: string;
  header?: boolean;
  tabColor?: string | undefined;
};

export type SheetsSheetDialogProps = {
  /** The sheet being edited; undefined keeps the dialog closed. */
  sheet: SheetSettings | undefined;
  /** Delete is offered only while the workbook has more than one sheet. */
  canDelete: boolean;
  onChange: (sheetId: string, patch: SheetSettingsPatch) => void;
  onDelete: (sheetId: string) => void;
  onClose: () => void;
  labels?: SheetsLabels;
};

/**
 * One sheet's settings (pencil on the sheet in the left sidebar), on the dialog norm:
 * inline rows that autosave, Done closes, delete at the start of the footer — the same
 * shape as the calendar and address-book dialogs.
 */
export function SheetsSheetDialog({
  sheet,
  canDelete,
  onChange,
  onDelete,
  onClose,
  labels = sheetsLabels,
}: SheetsSheetDialogProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <>
      <Dialog open={sheet !== undefined} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sheets-dialog-surface" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{labels.sheetDialogTitle}</DialogTitle>
          </DialogHeader>
          {sheet ? (
            <>
              <SettingsTextRow
                label={labels.sheetName}
                value={sheet.name}
                onCommit={(name) => name.trim() && onChange(sheet.id, { name: name.trim() })}
              />
              <SettingsTextRow
                label={labels.sheetRef}
                description={labels.sheetRefDescription}
                value={sheet.ref}
                onCommit={(ref) => ref.trim() && onChange(sheet.id, { ref: ref.trim() })}
              />
              <SettingsSwitchRow
                label={labels.headerRow}
                description={labels.headerRowDescription}
                checked={sheet.header}
                onChange={(header) => onChange(sheet.id, { header })}
              />
              <FieldLabelRow layout="inline" label={labels.tabColor}>
                <SwatchColorPicker
                  value={sheet.tabColor ?? ""}
                  onChange={(tabColor) => onChange(sheet.id, { tabColor })}
                  colorLabel={labels.tabColor}
                  swatches={SHEETS_COLORS}
                  columns={SHEETS_COLOR_COLUMNS}
                  clear={{
                    label: labels.noTabColor,
                    onClear: () => onChange(sheet.id, { tabColor: undefined }),
                  }}
                >
                  <ColorSwatchTrigger
                    color={sheet.tabColor ?? ""}
                    label={labels.tabColor}
                    aria-haspopup="dialog"
                  />
                </SwatchColorPicker>
              </FieldLabelRow>
              <DialogFooter
                start={
                  canDelete ? (
                    <Button
                      variant="ghost"
                      severity="danger"
                      className="sheets-danger-text"
                      label={labels.deleteSheet}
                      onClick={() => setConfirmDelete(true)}
                    />
                  ) : undefined
                }
              >
                <Button variant="primary" onClick={onClose} label={labels.sheetDialogDone} />
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
      <SheetsDeleteSheetDialog
        sheetName={confirmDelete ? sheet?.name : undefined}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          if (sheet) onDelete(sheet.id);
          onClose();
        }}
        labels={labels}
      />
    </>
  );
}
