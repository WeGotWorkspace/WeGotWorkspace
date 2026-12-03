import { useState } from "react";
import { Button } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { Input } from "@/ui/input";

export type MailPickTimeDialogProps = {
  open: boolean;
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  /** Local time of the first choice offered. */
  defaultValue: Date;
  onConfirm: (date: Date) => void;
  onClose: () => void;
};

/** `YYYY-MM-DDTHH:mm` in local time, the value of a datetime-local field. */
function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function PickTimeBody({
  title,
  confirmLabel,
  cancelLabel,
  defaultValue,
  onConfirm,
  onClose,
}: Omit<MailPickTimeDialogProps, "open">) {
  const [value, setValue] = useState(() => toLocalInput(defaultValue));
  const parsed = new Date(value);
  const valid = value !== "" && !Number.isNaN(parsed.getTime());
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <Input
        type="datetime-local"
        aria-label={title}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <DialogFooter>
        <Button type="button" variant="outline" label={cancelLabel} onClick={onClose} />
        <Button
          type="button"
          variant="primary"
          label={confirmLabel}
          disabled={!valid}
          onClick={() => {
            if (!valid) return;
            onConfirm(parsed);
            onClose();
          }}
        />
      </DialogFooter>
    </>
  );
}

/** A date and time picker in a small dialog: Snooze until…, Send later… */
export function MailPickTimeDialog({ open, ...rest }: MailPickTimeDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && rest.onClose()}>
      <DialogContent className="mail-dialog-surface">
        {open ? <PickTimeBody {...rest} /> : null}
      </DialogContent>
    </Dialog>
  );
}
