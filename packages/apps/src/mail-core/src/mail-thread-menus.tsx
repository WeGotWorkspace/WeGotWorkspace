import { memo } from "react";
import { Clock } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { mailSnoozeEntries, type MailSnoozeMenuProps } from "@/mail-core/src/mail-snooze-entries";

/** Snooze: a few quick times, a picker, and "remove snooze" when one is set. */
export const MailSnoozeMenu = memo(function MailSnoozeMenu({
  L,
  now,
  snoozed,
  onSnooze,
  onPickTime,
}: MailSnoozeMenuProps) {
  const entries = mailSnoozeEntries({ L, now, snoozed, onSnooze, onPickTime });
  return (
    <DropdownMenu
      align="end"
      items={entries}
      trigger={<IconButton label={L.snooze} icon={<Clock />} variant="outline" />}
    />
  );
});
