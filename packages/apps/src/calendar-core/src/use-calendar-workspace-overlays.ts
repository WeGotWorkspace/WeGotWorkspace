import { useMemo } from "react";
import type { CalendarEventsMap } from "@/lib/calendar-engine";
import type { ComponentProps } from "react";
import type { CalendarRemindersSidebar } from "@/calendar-core/src/calendar-task-due-sidebar";
import { partitionCalendarTaskDueSidebarLists } from "@/calendar-core/src/calendar-task-due-sidebar";
import type { CalendarDateRange } from "@/calendar-core/src/calendar-event-model";
import { useCalendarOverlayHiddenIds } from "@/calendar-core/src/use-calendar-overlay-hidden-ids";
import { useCalendarTaskDueOverlay } from "@/calendar-core/src/use-calendar-task-due-overlay";
import {
  useCalendarBirthdays,
  useCalendarBirthdaysHidden,
} from "@/calendar-core/src/use-calendar-birthdays";
import type { CalendarContactsStore } from "@/calendar-core/src/calendar-contact-cards-context";
import type { ContactsUIData } from "@/lib/models/contacts-types";
import { createSharedStore } from "@/lib/offline/core/shared-store";
import type { TasksUIData } from "@/lib/models/tasks-types";

type RemindersProps = Omit<ComponentProps<typeof CalendarRemindersSidebar>, "labels">;

export type CalendarWorkspaceOverlaysArgs = {
  /** Story/test Tasks fixture; live Calendar hydrates from Dexie. */
  taskDueBootstrap?: TasksUIData;
  /** Story/test Contacts fixture for Birthdays; live Calendar reads the Contacts cache. */
  contactsBootstrap?: ContactsUIData;
  /** The cached contacts the invitee search already reads. */
  contacts: {
    store: CalendarContactsStore;
    cacheComplete: boolean;
    startDownload: () => void;
  };
  dateRange: CalendarDateRange;
  online: boolean;
  /** The Birthdays calendar's name on list rows. */
  birthdaysName: string;
  /** The events the List presentation lists; the overlays are added to them. */
  listBaseEvents: CalendarEventsMap | undefined;
};

/**
 * Calendar's render-only overlays and their sidebar state: Tasks due dates per task list and
 * the Birthdays calendar (#2934). Keeps that wiring out of the workspace component.
 */
export function useCalendarWorkspaceOverlays({
  taskDueBootstrap,
  contactsBootstrap,
  contacts,
  dateRange,
  online,
  birthdaysName,
  listBaseEvents,
}: CalendarWorkspaceOverlaysArgs) {
  const { hiddenOverlayTaskListIds, setHiddenOverlayTaskListIds, toggleOverlayTaskListVisibility } =
    useCalendarOverlayHiddenIds();
  const taskDueOverlay = useCalendarTaskDueOverlay({
    preset: taskDueBootstrap ?? null,
    hiddenListIds: hiddenOverlayTaskListIds,
  });
  const { ownedLists, sharedLists } = useMemo(
    () => partitionCalendarTaskDueSidebarLists(taskDueOverlay.taskLists),
    [taskDueOverlay.taskLists],
  );
  const reminders: RemindersProps = {
    lists: ownedLists,
    sharedLists,
    hiddenListIds: hiddenOverlayTaskListIds,
    onSetHiddenListIds: setHiddenOverlayTaskListIds,
    onToggleVisibility: toggleOverlayTaskListVisibility,
  };

  const { birthdaysHidden, toggleBirthdaysHidden } = useCalendarBirthdaysHidden();
  const fixtureContacts = useMemo(
    () =>
      contactsBootstrap
        ? createSharedStore({
            cards: contactsBootstrap.cards,
            addressBooks: contactsBootstrap.addressBooks,
            cacheComplete: true,
          })
        : null,
    [contactsBootstrap],
  );
  const birthdayOverlay = useCalendarBirthdays({
    contacts: fixtureContacts ?? contacts.store,
    hidden: birthdaysHidden,
    range: dateRange,
    calendarName: birthdaysName,
    online,
    contactsCacheComplete: Boolean(contactsBootstrap) || contacts.cacheComplete,
    startContactsDownload: contactsBootstrap ? undefined : contacts.startDownload,
  });

  // The grid gets the overlays as their own props; the List presentation reads one map.
  const listEvents = useMemo(
    () => withOverlayEvents(listBaseEvents, [taskDueOverlay.overlayEvents, birthdayOverlay.events]),
    [listBaseEvents, taskDueOverlay.overlayEvents, birthdayOverlay.events],
  );

  return {
    taskDueOverlay,
    listEvents,
    reminders,
    birthdays: {
      hidden: birthdaysHidden,
      onToggleVisibility: toggleBirthdaysHidden,
      overlay: birthdayOverlay,
    },
  };
}

/** `base` plus every overlay row; `base` itself when there is nothing to add. */
export function withOverlayEvents(
  base: CalendarEventsMap | undefined,
  overlays: readonly CalendarEventsMap[],
): CalendarEventsMap | undefined {
  const extra = overlays.filter((overlay) => overlay.size > 0);
  if (extra.length === 0) return base;
  const merged: CalendarEventsMap = new Map(base);
  for (const overlay of extra) for (const [key, event] of overlay) merged.set(key, event);
  return merged;
}
