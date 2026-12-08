import { useState } from "react";
import { Button } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { SheetsDeleteSheetDialog } from "@/sheets-core/src/sheets-delete-sheet-dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { ColorSwatchTrigger } from "@/ui/color-swatch-trigger";
import {
  AutosaveStatusProvider,
  AutosaveStatusTag,
  useReportAutosaveStatus,
  useTrackAutosave,
  type AutosaveStatus,
} from "@/ui/autosave-status";
import { SwatchColorPicker } from "@/ui/swatch-color-picker";
import { CALENDAR_COLOR_SWATCHES } from "@/lib/calendar/calendar-colors";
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
  /** The collab save's state: the status tag shows Saving / Unsaved until it has gone through. */
  saveStatus?: AutosaveStatus;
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
  saveStatus = "saved",
  labels = sheetsLabels,
}: SheetsSheetDialogProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <>
      <Dialog open={sheet !== undefined} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sheets-dialog-surface" aria-describedby={undefined}>
          <AutosaveStatusProvider>
            <SheetForm
              sheet={sheet}
              canDelete={canDelete}
              saveStatus={saveStatus}
              onChange={onChange}
              onClose={onClose}
              onAskDelete={() => setConfirmDelete(true)}
              labels={labels}
            />
          </AutosaveStatusProvider>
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

/** The dialog's content: its own component so the autosave tag can track the edits. */
function SheetForm({
  sheet,
  canDelete,
  saveStatus,
  onChange,
  onClose,
  onAskDelete,
  labels,
}: Pick<SheetsSheetDialogProps, "sheet" | "canDelete" | "saveStatus" | "onChange" | "onClose"> & {
  onAskDelete: () => void;
  labels: SheetsLabels;
}) {
  const track = useTrackAutosave();
  // The sheet edit is a collab edit: the tag follows the collab save.
  useReportAutosaveStatus(saveStatus ?? "saved");
  const change = (sheetId: string, patch: SheetSettingsPatch) =>
    void track(() => onChange(sheetId, patch));
  return (
    <>
      <DialogHeader end={<AutosaveStatusTag />}>
        <DialogTitle>{labels.sheetDialogTitle}</DialogTitle>
      </DialogHeader>
      {sheet ? (
        <>
          <SettingsTextRow
            label={labels.sheetName}
            value={sheet.name}
            onCommit={(name) => name.trim() && change(sheet.id, { name: name.trim() })}
            trailing={
              <SwatchColorPicker
                value={sheet.tabColor ?? ""}
                onChange={(tabColor) => change(sheet.id, { tabColor })}
                colorLabel={labels.tabColor}
                swatches={CALENDAR_COLOR_SWATCHES}
                clear={{
                  label: labels.noTabColor,
                  onClear: () => change(sheet.id, { tabColor: undefined }),
                }}
              >
                <ColorSwatchTrigger
                  color={sheet.tabColor}
                  label={labels.tabColor}
                  aria-haspopup="dialog"
                />
              </SwatchColorPicker>
            }
          />
          <SettingsTextRow
            label={labels.sheetRef}
            description={labels.sheetRefDescription}
            value={sheet.ref}
            onCommit={(ref) => ref.trim() && change(sheet.id, { ref: ref.trim() })}
          />
          <SettingsSwitchRow
            label={labels.headerRow}
            description={labels.headerRowDescription}
            checked={sheet.header}
            onChange={(header) => change(sheet.id, { header })}
          />
          <DialogFooter
            start={
              canDelete ? (
                <Button
                  variant="ghost"
                  severity="danger"
                  className="sheets-danger-text"
                  label={labels.deleteSheet}
                  onClick={() => onAskDelete()}
                />
              ) : undefined
            }
          >
            <Button variant="primary" onClick={onClose} label={labels.sheetDialogDone} />
          </DialogFooter>
        </>
      ) : null}
    </>
  );
}
