import { useMemo, type ReactNode } from "react";
import { TooltipProvider } from "@/ui/tooltip";
import {
  CalendarContactCardsContext,
  type CalendarContactCardsSource,
} from "@/calendar-core/src/calendar-contact-cards-context";

/**
 * The Calendar workspace's providers: tooltips, and the cached contacts for the invitee
 * picker. The context value only changes with the account, so a contacts sync page does
 * not re-render the workspace through it (#3270).
 */
export function CalendarWorkspaceProviders({
  contacts,
  children,
}: {
  contacts: CalendarContactCardsSource;
  children: ReactNode;
}) {
  const { store, refreshCards } = contacts;
  const source = useMemo(() => ({ store, refreshCards }), [store, refreshCards]);
  return (
    <CalendarContactCardsContext.Provider value={source}>
      <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
    </CalendarContactCardsContext.Provider>
  );
}
