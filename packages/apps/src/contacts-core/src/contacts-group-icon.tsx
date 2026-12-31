import type { ReactElement } from "react";
import { UsersRound } from "lucide-react";
import { cn } from "@/lib/utils";
import "@/contacts-core/src/contacts-group-icon.css";

export type ContactsGroupIconProps = {
  className?: string;
};

/** Lucide group glyph in the row's ink. Address books have no colour, so neither do groups. */
export function ContactsGroupIcon({ className }: ContactsGroupIconProps): ReactElement {
  return <UsersRound className={cn("contacts-group-icon", className)} aria-hidden />;
}
