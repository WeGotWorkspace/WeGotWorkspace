import { useEffect, useId, useState } from "react";
import { Button } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

export type SheetsNumberPrompt = {
  title: string;
  label: string;
  description?: string;
  value: number;
  min: number;
  max: number;
  onApply: (value: number) => void;
};

export type SheetsNumberDialogProps = {
  /** What to ask; undefined keeps the dialog closed. */
  prompt: SheetsNumberPrompt | undefined;
  onClose: () => void;
  labels?: SheetsLabels;
};

/** "Custom…" from a format-bar menu: one whole number, applied on Enter or Apply. */
export function SheetsNumberDialog({
  prompt,
  onClose,
  labels = sheetsLabels,
}: SheetsNumberDialogProps) {
  const id = useId();
  const [text, setText] = useState("");
  useEffect(() => {
    if (prompt) setText(String(prompt.value));
  }, [prompt]);

  const n = Number(text);
  const valid =
    prompt !== undefined &&
    text.trim() !== "" &&
    Number.isInteger(n) &&
    n >= prompt.min &&
    n <= prompt.max;

  return (
    <Dialog open={prompt !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sheets-dialog-surface" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{prompt?.title}</DialogTitle>
        </DialogHeader>
        {prompt ? (
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault();
              if (!valid) return;
              prompt.onApply(n);
              onClose();
            }}
          >
            <FieldLabelRow
              layout="inline"
              fill
              label={prompt.label}
              description={
                valid || text.trim() === "" ? (
                  prompt.description
                ) : (
                  <span className="sheets-field-error">
                    {labels.numberOutOfRange(prompt.min, prompt.max)}
                  </span>
                )
              }
              htmlFor={id}
            >
              <Input
                id={id}
                {...NO_AUTOFILL}
                type="number"
                inputMode="numeric"
                min={prompt.min}
                max={prompt.max}
                step={1}
                // Opened from the user's own "Custom…": the field takes focus.
                autoFocus
                value={text}
                aria-invalid={valid || text.trim() === "" ? undefined : true}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setText(event.target.value)}
              />
            </FieldLabelRow>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} label={labels.cancel} />
              <Button type="submit" variant="primary" disabled={!valid} label={labels.apply} />
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
