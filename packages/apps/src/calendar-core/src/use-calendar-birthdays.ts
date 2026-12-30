import { useCallback, useEffect, useState } from "react";
import type { Temporal } from "@/lib/datetime/temporal";
import {
  buildBirthdayOverlay,
  EMPTY_BIRTHDAY_OVERLAY,
  type BirthdayOverlayModel,
} from "@/calendar-core/src/calendar-birthday-overlay";
import { calendarViewPrefs } from "@/calendar-core/src/calendar-view-prefs";
import type {
  CalendarContactsSnapshot,
  CalendarContactsStore,
} from "@/calendar-core/src/calendar-contact-cards-context";
import { contactBirthdays } from "@/lib/contacts-birthdays/contact-birthdays";
import { useStoreSelector } from "@/lib/offline/core/shared-store";
import { useAddressBooksHiddenByProject } from "@/lib/projects/address-book-scope";

/** Calendar-local show/hide of the Birthdays calendar. Default: shown. */
export function useCalendarBirthdaysHidden() {
  const [hidden, setHidden] = useState(() => calendarViewPrefs.read()?.birthdaysHidden === true);
  const toggleBirthdaysHidden = useCallback(() => {
    setHidden((current) => {
      calendarViewPrefs.patch({ birthdaysHidden: !current });
      return !current;
    });
  }, []);
  return { birthdaysHidden: hidden, toggleBirthdaysHidden };
}

export type CalendarBirthdaysArgs = {
  /** Cached contacts (the invitee hook's store), or a story/test fixture in one. */
  contacts: CalendarContactsStore;
  hidden: boolean;
  range: { start: Temporal.PlainDate; end: Temporal.PlainDate };
  /** The calendar's name on list rows ("Birthdays"). */
  calendarName?: string;
  online: boolean;
  /** This browser's Contacts first download is finished (sync tokens stored). */
  contactsCacheComplete: boolean;
  /**
   * Starts, resumes or joins the shared, paced Contacts first download while this browser's
   * contacts cache is not finished; called while Birthdays is shown and online. It must
   * be idempotent (`ensureContactsDownloaded` joins a running download and returns at once
   * when the cache is complete); the cache-changed topic brings the cards in.
   */
  startContactsDownload?: () => void;
};

const selectAddressBooks = (snapshot: CalendarContactsSnapshot) => snapshot.addressBooks;

/**
 * Same markers, titles, calendar name and address book (the popover shows the book's
 * name): the grid and the popover have nothing new to show.
 */
export function sameBirthdayOverlay(a: BirthdayOverlayModel, b: BirthdayOverlayModel): boolean {
  if (a.markers.length !== b.markers.length) return false;
  return a.markers.every((marker, index) => {
    const other = b.markers[index]!;
    return (
      marker.key === other.key &&
      marker.title === other.title &&
      marker.event.overlayLabel === other.event.overlayLabel &&
      marker.occurrence.birthday.addressBookName === other.occurrence.birthday.addressBookName &&
      marker.occurrence.birthday.addressBookId === other.occurrence.birthday.addressBookId
    );
  });
}

/**
 * The Birthdays calendar (#2934): birthdays of the contacts in the address books the suite
 * Project filter keeps, painted for the visible range. Hidden = nothing painted.
 *
 * It selects the overlay of the visible range from the contacts store, so a first-download
 * page that adds no birthday in that range does not render the Calendar (#3270).
 */
export function useCalendarBirthdays({
  contacts,
  hidden,
  range,
  calendarName,
  online,
  contactsCacheComplete,
  startContactsDownload,
}: CalendarBirthdaysArgs): BirthdayOverlayModel {
  const addressBooks = useStoreSelector(contacts, selectAddressBooks);
  const hiddenBooks = useAddressBooksHiddenByProject(addressBooks);

  useEffect(() => {
    if (hidden || !online || contactsCacheComplete || !startContactsDownload) return;
    startContactsDownload();
  }, [hidden, online, contactsCacheComplete, startContactsDownload]);

  const selectOverlay = useCallback(
    (snapshot: CalendarContactsSnapshot) =>
      hidden
        ? EMPTY_BIRTHDAY_OVERLAY
        : buildBirthdayOverlay(
            contactBirthdays(snapshot.cards, snapshot.addressBooks, hiddenBooks),
            range,
            calendarName,
          ),
    [hidden, hiddenBooks, range, calendarName],
  );
  return useStoreSelector(contacts, selectOverlay, sameBirthdayOverlay);
}
