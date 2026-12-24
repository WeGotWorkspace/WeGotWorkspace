import { useEffect, useRef } from "react";
import { linkedEventUid } from "@/calendar-core/src/calendar-route-search";

/**
 * A notification link `/calendar?event=<uid>` opens that event once Calendar has loaded it. Read
 * once when the page loads; an event that never shows up (deleted, not shared) opens nothing.
 */
export function useLinkedEventOpen(
  events: readonly { id: string; uid?: string }[],
  open: (eventId: string) => void,
): void {
  const uidRef = useRef(linkedEventUid());
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const uid = uidRef.current;
    if (!uid) return;
    const event = events.find((entry) => entry.uid === uid);
    if (!event) return;
    uidRef.current = null;
    openRef.current(event.id);
  }, [events]);
}
