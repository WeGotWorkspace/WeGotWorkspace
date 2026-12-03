import { Clock } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { mailSnoozePresets } from "@/mail-core/src/mail-snooze";

export type MailSnoozeMenuProps = {
  L: MailUILabels;
  now: Date;
  /** Already snoozed: the menu offers to remove it. */
  snoozed: boolean;
  onSnooze: (until: Date | null) => void;
  onPickTime: () => void;
};

/** Snooze: a few quick times, a picker, and "remove snooze" when one is set. */
export function MailSnoozeMenu({ L, now, snoozed, onSnooze, onPickTime }: MailSnoozeMenuProps) {
  const entries: DropdownMenuEntry[] = [
    { type: "heading", id: "heading", label: L.snoozeUntil },
    ...mailSnoozePresets(now).map((preset) => ({
      id: preset.id,
      label: L.snoozePresets[preset.id],
      description: formatListDateTime(preset.date.toISOString()),
      onClick: () => onSnooze(preset.date),
    })),
    { type: "separator" as const, id: "pick-sep" },
    { id: "pick", label: L.snoozePick, icon: <Clock aria-hidden />, onClick: onPickTime },
  ];
  if (snoozed) {
    entries.push({
      id: "remove",
      label: L.toastSnoozeRemoved,
      onClick: () => onSnooze(null),
    });
  }
  return (
    <DropdownMenu
      align="end"
      items={entries}
      trigger={<IconButton label={L.snooze} icon={<Clock />} variant="outline" />}
    />
  );
}
