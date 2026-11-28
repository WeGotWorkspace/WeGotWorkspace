import { useEffect, useId, useState } from "react";
import { Button } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { sheetRefProblem, slugSheetRef } from "@/sheets-core/src/model/sheet-ref";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

export type SheetsNewSheetDialogProps = {
  open: boolean;
  /** Suggested name ("sheet4"); the ref is made from it. */
  defaultName: string;
  /** Refs of the sheets that exist (a new ref must differ, case-insensitively). */
  takenRefs: readonly string[];
  onCreate: (sheet: { name: string; ref: string }) => void;
  onClose: () => void;
  labels?: SheetsLabels;
};

/**
 * "New sheet": nothing is made until Create, so the ref can be chosen up front. The ref
 * follows the name as a slug until it is edited by hand, then stays as typed.
 */
export function SheetsNewSheetDialog({
  open,
  defaultName,
  takenRefs,
  onCreate,
  onClose,
  labels = sheetsLabels,
}: SheetsNewSheetDialogProps) {
  const nameId = useId();
  const refId = useId();
  const [name, setName] = useState(defaultName);
  const [ref, setRef] = useState(slugSheetRef(defaultName));
  const [refEdited, setRefEdited] = useState(false);

  // Every opening starts fresh from the suggested name.
  useEffect(() => {
    if (!open) return;
    setName(defaultName);
    setRef(slugSheetRef(defaultName));
    setRefEdited(false);
  }, [open, defaultName]);

  const problem = sheetRefProblem(ref, takenRefs);
  const canCreate = name.trim() !== "" && problem === null;
  const create = () => {
    if (canCreate) onCreate({ name: name.trim(), ref: ref.trim() });
  };
  const refHint =
    problem === "empty"
      ? labels.sheetRefEmpty
      : problem === "taken"
        ? labels.sheetRefTaken
        : labels.sheetRefNewDescription;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sheets-dialog-surface" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{labels.newSheetTitle}</DialogTitle>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <FieldLabelRow layout="inline" fill label={labels.sheetName} htmlFor={nameId}>
            <Input
              id={nameId}
              {...NO_AUTOFILL}
              // The dialog opens on the user's own "+": the name takes focus.
              autoFocus
              value={name}
              placeholder={labels.newSheetNamePlaceholder}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                setName(event.target.value);
                if (!refEdited) setRef(slugSheetRef(event.target.value));
              }}
            />
          </FieldLabelRow>
          <FieldLabelRow
            layout="inline"
            fill
            label={labels.sheetRef}
            description={
              <span className={problem ? "sheets-field-error" : undefined}>{refHint}</span>
            }
            htmlFor={refId}
          >
            <Input
              id={refId}
              {...NO_AUTOFILL}
              value={ref}
              spellCheck={false}
              aria-invalid={problem ? true : undefined}
              onChange={(event) => {
                setRef(event.target.value);
                setRefEdited(true);
              }}
            />
          </FieldLabelRow>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} label={labels.cancel} />
            <Button
              type="submit"
              variant="primary"
              disabled={!canCreate}
              label={labels.newSheetCreate}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
