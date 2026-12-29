import { useMemo } from "react";
import { Temporal } from "@/lib/datetime/temporal";
import {
  BIRTHDAYS_COLOR,
  birthdaysOn,
  contactCardHref,
  type ContactBirthday,
} from "@/lib/contacts-birthdays/contact-birthdays";
import {
  useContactsCacheSnapshot,
  useScopedContactBirthdays,
} from "@/lib/contacts-birthdays/use-contact-birthdays";
import { readOfflineContactsUsername } from "@/lib/offline/core/offline-session";
import type { UseContactsLiveInboundArgs } from "@/lib/offline/contacts/use-contacts-live-inbound";
import type { DashboardRow } from "@/wegotworkspace/src/dashboard/dashboard-model";

export function localDate(now: Date): Temporal.PlainDate {
  return Temporal.PlainDate.from({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  });
}

/** Contacts whose birthday is today (#2934): the name, the age when known, the address book. */
export function birthdayRows(
  birthdays: readonly ContactBirthday[],
  today: Temporal.PlainDate,
): DashboardRow[] {
  return birthdaysOn(birthdays, today).map(({ birthday, age }): DashboardRow => ({
    id: `birthday:${birthday.cardId}`,
    title: birthday.name,
    detail: age === undefined ? "Birthday" : `Turns ${age}`,
    href: contactCardHref(birthday.cardId),
    appId: "contacts",
    source: { label: birthday.addressBookName, color: BIRTHDAYS_COLOR },
  }));
}

/**
 * Today's birthdays from the Contacts offline cache, narrowed by the suite Project filter.
 * Home never downloads contacts: without a cache the list is empty. Render
 * `ContactsCacheLiveSync` with `liveSync` to keep it current.
 */
export function useDashboardBirthdayRows(now: Date): {
  rows: DashboardRow[];
  liveSync: UseContactsLiveInboundArgs;
} {
  const { cards, addressBooks, liveSync } = useContactsCacheSnapshot(
    readOfflineContactsUsername() ?? "",
  );
  const birthdays = useScopedContactBirthdays(cards, addressBooks);
  // The minute clock ticks every minute; the rows only change with the day.
  const day = localDate(now).toString();
  const rows = useMemo(
    () => birthdayRows(birthdays, Temporal.PlainDate.from(day)),
    [birthdays, day],
  );
  return { rows, liveSync };
}
