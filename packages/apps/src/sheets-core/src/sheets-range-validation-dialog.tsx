import { Button } from "@/button/src/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import type { ColumnValidation } from "@/sheets-core/src/model/view";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsValidationFields } from "@/sheets-core/src/sheets-validation-fields";

export type SheetsRangeValidationDialogProps = {
  open: boolean;
  /** The range as the file writes it (`status1:status5`). */
  rangeText: string;
  validate: ColumnValidation;
  /** Number rules apply to some column of the range / text rules do. */
  numeric: boolean;
  text: boolean;
  lists: readonly string[];
  onChange: (next: ColumnValidation | undefined) => void;
  onClose: () => void;
  labels?: SheetsLabels;
};

/**
 * Data validation for the selected cells (spec §3.3.2, rules for cell ranges): the rows of a
 * column's Validation, autosaved, Done closes. Remove sits at the start of the footer.
 */
export function SheetsRangeValidationDialog({
  open,
  rangeText,
  validate,
  numeric,
  text,
  lists,
  onChange,
  onClose,
  labels = sheetsLabels,
}: SheetsRangeValidationDialogProps) {
  const hasRule = Object.keys(validate).length > 0;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sheets-dialog-surface" data-testid="range-validation-dialog">
        <DialogHeader>
          <DialogTitle>{labels.rangeValidationTitle}</DialogTitle>
          <DialogDescription>{labels.rangeValidationDescription(rangeText)}</DialogDescription>
        </DialogHeader>
        <SheetsValidationFields
          validate={validate}
          numeric={numeric}
          text={text}
          lists={lists}
          onChange={onChange}
          labels={labels}
        />
        <DialogFooter
          start={
            hasRule ? (
              <Button
                variant="ghost"
                severity="danger"
                className="sheets-danger-text"
                label={labels.rangeValidationRemove}
                onClick={() => {
                  onChange(undefined);
                  onClose();
                }}
              />
            ) : undefined
          }
        >
          <Button variant="primary" onClick={onClose} label={labels.rangeValidationDone} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
