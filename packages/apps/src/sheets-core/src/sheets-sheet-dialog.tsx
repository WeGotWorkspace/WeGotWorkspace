import { useState } from "react";
import { Button, IconButton } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { SheetsDeleteSheetDialog } from "@/sheets-core/src/sheets-delete-sheet-dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { X } from "lucide-react";
import { SettingsGroup, SettingsSwitchRow, SettingsTextRow } from "./sheets-settings-fields";

export type SheetSettings = {
  id: string;
  name: string;
  ref: string;
  /** Row 1 holds the column names (YCSV `header`, #2491). */
  header: boolean;
};
/** A validation rule over a range of cells (spec §3.3.2), as shown in the list. */
export type SheetRuleItem = { at: string; range: string; summary: string };
export type SheetSettingsPatch = { name?: string; ref?: string; header?: boolean };

export type SheetsSheetDialogProps = {
  /** The sheet being edited; undefined keeps the dialog closed. */
  sheet: SheetSettings | undefined;
  /** Delete is offered only while the workbook has more than one sheet. */
  canDelete: boolean;
  /** The sheet's validation rules for ranges of cells, later ones win. */
  rules?: readonly SheetRuleItem[];
  onRemoveRule?: (sheetId: string, at: string) => void;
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
  rules = [],
  onRemoveRule,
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
              {rules.length ? (
                <SettingsGroup label={labels.validationRulesSection}>
                  <p className="sheets-settings-hint">{labels.validationRulesDescription}</p>
                  <ul className="sheets-rule-list" data-testid="validation-rules">
                    {rules.map((rule) => (
                      <li key={rule.at} className="sheets-rule-list__item">
                        <span className="sheets-rule-list__text">
                          <code>{rule.range}</code> {rule.summary}
                        </span>
                        <IconButton
                          variant="ghost"
                          label={labels.validationRuleRemove(rule.range)}
                          onClick={() => onRemoveRule?.(sheet.id, rule.at)}
                          icon={<X aria-hidden />}
                        />
                      </li>
                    ))}
                  </ul>
                </SettingsGroup>
              ) : null}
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
