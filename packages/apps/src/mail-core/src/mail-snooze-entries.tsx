import { Clock } from "lucide-react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import type { DropdownMenuSubmenuEntry } from "@/menu-dropdown/src/dropdown-menu";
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

/** The Snooze menu's rows: the presets, Pick a time, and Remove snooze while it is snoozed. */
export function mailSnoozeEntries({
  L,
  now,
  snoozed,
  onSnooze,
  onPickTime,
}: MailSnoozeMenuProps): DropdownMenuSubmenuEntry[] {
  const entries: DropdownMenuSubmenuEntry[] = [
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
      label: L.snoozeRemove,
      onClick: () => onSnooze(null),
    });
  }
  return entries;
}
