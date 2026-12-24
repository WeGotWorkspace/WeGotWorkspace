// The Share menu's rows, one source for Docs, Sheets and Notes: Invite others, the
// downloads, Print. Groups are split by a separator; an empty group leaves no gap.
import { Printer, UserPlus } from "lucide-react";
import type { ReactNode } from "react";

export type ShareMenuItem =
  | {
      type?: undefined;
      id: string;
      label: string;
      icon?: ReactNode;
      onClick: () => void;
      disabled?: boolean;
    }
  | { type: "separator"; id: string };

type Row = { label: string; onClick: () => void; disabled?: boolean };

export const inviteMenuItem = ({ label, onClick }: Row): ShareMenuItem => ({
  id: "invite",
  label,
  icon: <UserPlus />,
  onClick,
});

/** Print (the browser's dialog also saves as PDF). Same id and icon everywhere. */
export const printMenuItem = ({ label, onClick, disabled }: Row): ShareMenuItem => ({
  id: "print",
  label,
  icon: <Printer />,
  disabled,
  onClick,
});

/** Invite, then downloads, then Print, with a separator between the groups that exist. */
export function shareMenuItems(groups: {
  invite?: ShareMenuItem;
  downloads?: readonly ShareMenuItem[];
  print: ShareMenuItem;
}): ShareMenuItem[] {
  return [groups.invite ? [groups.invite] : [], [...(groups.downloads ?? [])], [groups.print]]
    .filter((group) => group.length > 0)
    .flatMap((group, index) =>
      index === 0 ? group : [{ type: "separator" as const, id: `group-${index}` }, ...group],
    );
}
