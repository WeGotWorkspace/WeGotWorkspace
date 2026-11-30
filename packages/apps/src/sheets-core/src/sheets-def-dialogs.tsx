import { useEffect, useId, useState } from "react";
import { Button } from "@/button/src/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** One field of a definition dialog; `problem` blocks Save while it returns a reason. */
export type DefField = {
  id: string;
  label: string;
  value: string;
  description?: string;
  code?: boolean;
  placeholder?: string;
  problem?: (value: string) => string | null;
};

export type DefEditRequest = {
  title: string;
  fields: DefField[];
  /** Save (Create for a new list). */
  submitLabel?: string;
  onSubmit: (values: Record<string, string>) => void;
};

/**
 * Edit a value, a list or an option (and name a new list): a record, so Save / Cancel
 * (the dialog norm), not autosave. A rename that cells use is confirmed after this.
 */
export function SheetsDefEditDialog({
  request,
  onClose,
  labels = sheetsLabels,
}: {
  /** Undefined keeps the dialog closed. */
  request: DefEditRequest | undefined;
  onClose: () => void;
  labels?: SheetsLabels;
}) {
  const baseId = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    if (request) setValues(Object.fromEntries(request.fields.map((f) => [f.id, f.value])));
  }, [request]);
  const problems = Object.fromEntries(
    (request?.fields ?? []).map((f) => [f.id, f.problem?.(values[f.id] ?? f.value) ?? null]),
  );
  const canSave = Object.values(problems).every((p) => p === null);
  const submit = () => {
    if (!request || !canSave) return;
    request.onSubmit(values);
  };

  return (
    <Dialog open={request !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sheets-dialog-surface" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{request?.title}</DialogTitle>
        </DialogHeader>
        {request ? (
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {request.fields.map((field, index) => {
              const id = `${baseId}-${field.id}`;
              const problem = problems[field.id];
              return (
                <FieldLabelRow
                  key={field.id}
                  layout="inline"
                  fill
                  label={field.label}
                  description={
                    problem ? (
                      <span className="sheets-field-error">{problem}</span>
                    ) : (
                      field.description
                    )
                  }
                  htmlFor={id}
                >
                  <Input
                    id={id}
                    {...NO_AUTOFILL}
                    // The dialog opens on the user's own menu pick: the first field takes focus.
                    autoFocus={index === 0}
                    className={field.code ? "font-mono" : undefined}
                    value={values[field.id] ?? field.value}
                    placeholder={field.placeholder}
                    spellCheck={false}
                    aria-invalid={problem ? true : undefined}
                    onFocus={(event) => index === 0 && event.target.select()}
                    onChange={(event) =>
                      setValues((current) => ({ ...current, [field.id]: event.target.value }))
                    }
                  />
                </FieldLabelRow>
              );
            })}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} label={labels.cancel} />
              <Button
                type="submit"
                variant="primary"
                disabled={!canSave}
                label={request.submitLabel ?? labels.save}
              />
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export type DefUpdateRequest = {
  from: string;
  to: string;
  cells: number;
  /** `true`: the cells follow the new name; `false`: they keep the old one. */
  onDecide: (update: boolean) => void;
};

/** "Update 3 cells?" after a rename that cells use: update them, keep them, or go back. */
export function SheetsDefUpdateCellsDialog({
  request,
  onClose,
  labels = sheetsLabels,
}: {
  request: DefUpdateRequest | undefined;
  onClose: () => void;
  labels?: SheetsLabels;
}) {
  return (
    <AlertDialog open={request !== undefined} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {request ? labels.updateCellsTitle(request.cells) : ""}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {request ? labels.updateCellsDescription(request.from, request.to) : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
          <Button
            variant="outline"
            label={labels.updateCellsKeep}
            onClick={() => request?.onDecide(false)}
          />
          <AlertDialogAction asChild>
            <Button
              variant="primary"
              label={labels.updateCellsConfirm}
              onClick={() => request?.onDecide(true)}
            />
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type DefDeleteRequest = {
  name: string;
  /** Cells using it, or undefined when not counted (a sheet's own defs). */
  cells: number | undefined;
  onConfirm: () => void;
};

/** "Delete “korting”?" with what it breaks, the sheet delete's shape. */
export function SheetsDefDeleteDialog({
  request,
  onClose,
  labels = sheetsLabels,
}: {
  request: DefDeleteRequest | undefined;
  onClose: () => void;
  labels?: SheetsLabels;
}) {
  const cells = request?.cells;
  return (
    <AlertDialog open={request !== undefined} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{request ? labels.deleteDefTitle(request.name) : ""}</AlertDialogTitle>
          {cells !== undefined ? (
            <AlertDialogDescription>
              {cells > 0 ? labels.deleteDefUsed(cells) : labels.deleteDefUnused}
            </AlertDialogDescription>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant="ghost"
              severity="danger"
              className="sheets-danger-wash"
              label={labels.deleteDefConfirm}
              onClick={() => request?.onConfirm()}
            />
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
