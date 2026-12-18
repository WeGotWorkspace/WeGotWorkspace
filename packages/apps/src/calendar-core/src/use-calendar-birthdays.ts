import { useCallback, useEffect, useMemo, useState } from "react";
import type { Temporal } from "@js-temporal/polyfill";
import {
  buildBirthdayOverlay,
  EMPTY_BIRTHDAY_OVERLAY,
  type BirthdayOverlayModel,
} from "@/calendar-core/src/calendar-birthday-overlay";
import { calendarViewPrefs } from "@/calendar-core/src/calendar-view-prefs";
import { useScopedContactBirthdays } from "@/lib/contacts-birthdays/use-contact-birthdays";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";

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
  /** Cached contact cards (the invitee hook's), or a story/test fixture. */
  cards: readonly ContactCard[];
  addressBooks: readonly AddressBook[];
  hidden: boolean;
  range: { start: Temporal.PlainDate; end: Temporal.PlainDate };
  /** The calendar's name on list rows ("Birthdays"). */
  calendarName?: string;
  online: boolean;
  /**
   * Starts (or joins) the shared, paced Contacts first download when this browser has no
   * contacts cache yet; called while Birthdays is shown, online and without cards. It must
   * be idempotent (`ensureContactsDownloaded` joins a running download and returns at once
   * when the cache is complete); the cache-changed topic brings the cards in.
   */
  startContactsDownload?: () => void;
};

/**
 * The Birthdays calendar (#2934): birthdays of the contacts in the address books the suite
 * Project filter keeps, painted for the visible range. Hidden = nothing painted.
 */
export function useCalendarBirthdays({
  cards,
  addressBooks,
  hidden,
  range,
  calendarName,
  online,
  startContactsDownload,
}: CalendarBirthdaysArgs): BirthdayOverlayModel {
  const birthdays = useScopedContactBirthdays(cards, addressBooks);
  const noContacts = cards.length === 0;

  useEffect(() => {
    if (hidden || !online || !noContacts || !startContactsDownload) return;
    startContactsDownload();
  }, [hidden, online, noContacts, startContactsDownload]);

  return useMemo(
    () => (hidden ? EMPTY_BIRTHDAY_OVERLAY : buildBirthdayOverlay(birthdays, range, calendarName)),
    [hidden, birthdays, range, calendarName],
  );
}
