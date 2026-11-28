import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { SheetsDeleteSheetDialog } from "@/sheets-core/src/sheets-delete-sheet-dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SettingsTextRow } from "./sheets-settings-fields";

export type SheetSettings = {
  id: string;
  name: string;
  ref: string;
  frozenRows: number;
  rowCount: number;
};
export type SheetSettingsPatch = { name?: string; ref?: string; frozenRows?: number };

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
              <SettingsTextRow
                label={labels.frozenRows}
                description={labels.frozenRowsDescription}
                type="number"
                value={String(sheet.frozenRows)}
                onCommit={(text) => {
                  const rows = Math.round(Number(text));
                  if (Number.isFinite(rows))
                    onChange(sheet.id, {
                      frozenRows: Math.max(0, Math.min(sheet.rowCount, rows)),
                    });
                }}
              />
              <DialogFooter
                start={
                  canDelete ? (
                    <IconButton
                      variant="outline"
                      severity="danger"
                      label={labels.deleteSheet}
                      icon={<Trash2 aria-hidden />}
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
