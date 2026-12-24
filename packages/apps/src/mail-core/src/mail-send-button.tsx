import { useState } from "react";
import { ChevronDown, Clock, Save, Send } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailPickTimeDialog } from "@/mail-core/src/mail-pick-time-dialog";
import { mailSnoozePresets } from "@/mail-core/src/mail-snooze";

export type MailSendButtonProps = {
  L: MailUILabels;
  /** Now, for the "send later" choices. */
  now: Date;
  disabled?: boolean;
  onSend: () => void;
  onSendLater: (at: Date) => void;
  /** Save as draft: on top of the menu when set. */
  onSaveDraft?: () => void;
};

/** Send, with a menu beside it for Save as draft and Send later. */
export function MailSendButton({
  L,
  now,
  disabled,
  onSend,
  onSendLater,
  onSaveDraft,
}: MailSendButtonProps) {
  const [picking, setPicking] = useState(false);
  const saveEntries: DropdownMenuEntry[] = onSaveDraft
    ? [
        {
          id: "save-draft",
          label: L.composeSaveDraft,
          icon: <Save aria-hidden />,
          onClick: onSaveDraft,
        },
        { type: "separator", id: "save-sep" },
      ]
    : [];
  const entries: DropdownMenuEntry[] = [
    ...saveEntries,
    { type: "heading", id: "later", label: L.composeSendLater },
    ...mailSnoozePresets(now).map((preset) => ({
      id: preset.id,
      label: L.snoozePresets[preset.id],
      description: formatListDateTime(preset.date.toISOString()),
      onClick: () => onSendLater(preset.date),
    })),
    { type: "separator", id: "pick-sep" },
    {
      id: "pick",
      label: L.composeSendLaterPick,
      icon: <Clock aria-hidden />,
      onClick: () => setPicking(true),
    },
  ];
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);

  return (
    <>
      <span className="mail-send">
        <Button
          type="button"
          variant="primary"
          label={L.composeSend}
          icon={<Send />}
          disabled={disabled}
          onClick={onSend}
          className="mail-send__main"
        />
        <DropdownMenu
          align="end"
          disabled={disabled}
          items={entries}
          trigger={
            <IconButton
              label={L.composeSendOptions}
              icon={<ChevronDown />}
              variant="primary"
              disabled={disabled}
              className="mail-send__menu"
            />
          }
        />
      </span>
      <MailPickTimeDialog
        open={picking}
        title={L.composeSendLaterPick}
        confirmLabel={L.composeSendLater}
        cancelLabel={L.dialogCancel}
        defaultValue={tomorrow}
        onConfirm={onSendLater}
        onClose={() => setPicking(false)}
      />
    </>
  );
}
