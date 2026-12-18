import { Temporal } from "@js-temporal/polyfill";
import { contactPersonName, findBirthAnniversary } from "@/lib/models/contacts-display";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";

/**
 * A contact's birthday as month and day, with the birth year when the card has one. Built from
 * the JSContact `anniversaries` entry with `kind: "birth"` (#2934).
 */
export type ContactBirthday = {
  cardId: string;
  addressBookId: string;
  addressBookName: string;
  name: string;
  month: number;
  day: number;
  year?: number;
};

/** One birthday on one date: the item Calendar paints and Home lists. */
export type BirthdayOccurrence = {
  birthday: ContactBirthday;
  date: Temporal.PlainDate;
  /** The age reached on `date`; absent without a birth year and in the birth year itself. */
  age?: number;
};

/** Apple and vCard 3.0 write a year-less birthday as 1604 (`X-APPLE-OMIT-YEAR`). */
const NO_YEAR_PLACEHOLDER = 1604;

type BirthDate = { month: number; day: number; year?: number };

function validMonthDay(month: unknown, day: unknown): boolean {
  return (
    typeof month === "number" &&
    typeof day === "number" &&
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31
  );
}

/** The birth date of a card, or null when it has none (or an unreadable one). */
export function contactBirthDate(card: ContactCard): BirthDate | null {
  const date = findBirthAnniversary(card)?.[1].date as
    | { "@type"?: string; utc?: string; year?: number; month?: number; day?: number }
    | null
    | undefined;
  if (!date || typeof date !== "object") return null;
  if (date["@type"] === "Timestamp") {
    if (typeof date.utc !== "string") return null;
    const instant = new Date(date.utc);
    if (Number.isNaN(instant.getTime())) return null;
    return {
      year: instant.getUTCFullYear(),
      month: instant.getUTCMonth() + 1,
      day: instant.getUTCDate(),
    };
  }
  const { year, month, day } = date;
  if (!validMonthDay(month, day)) return null;
  const knownYear =
    typeof year === "number" && Number.isInteger(year) && year !== NO_YEAR_PLACEHOLDER
      ? year
      : undefined;
  return { month: month as number, day: day as number, year: knownYear };
}

function firstAddressBookId(card: ContactCard): string | undefined {
  const ids = Object.entries(card.addressBookIds ?? {})
    .filter(([, member]) => member)
    .map(([id]) => id)
    .sort();
  return ids[0];
}

/**
 * The birthdays of the person cards in the shown address books. The same name with the same
 * birthday in two books counts once (the book that sorts first wins), so a contact copied
 * into a Team address book is not listed twice.
 */
export function contactBirthdays(
  cards: readonly ContactCard[],
  addressBooks: readonly AddressBook[],
  hiddenAddressBookIds: ReadonlySet<string> = new Set(),
): ContactBirthday[] {
  const bookNames = new Map(addressBooks.map((book) => [book.id, book.name?.trim() || book.id]));
  const seen = new Set<string>();
  const birthdays: ContactBirthday[] = [];
  const ordered = [...cards].sort((a, b) =>
    (firstAddressBookId(a) ?? "").localeCompare(firstAddressBookId(b) ?? ""),
  );
  for (const card of ordered) {
    if (card.kind === "group") continue;
    const addressBookId = firstAddressBookId(card);
    if (!addressBookId || hiddenAddressBookIds.has(addressBookId)) continue;
    const birth = contactBirthDate(card);
    if (!birth) continue;
    const name = contactPersonName(card);
    if (!name) continue;
    const dedupeKey = `${name.toLocaleLowerCase()}|${birth.month}-${birth.day}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    birthdays.push({
      cardId: card.id,
      addressBookId,
      addressBookName: bookNames.get(addressBookId) ?? addressBookId,
      name,
      ...birth,
    });
  }
  return birthdays;
}

/** The date a birthday falls on in `year`: 29 February moves to 28 February without a leap day. */
export function birthdayDateInYear(birthday: BirthDate, year: number): Temporal.PlainDate | null {
  const candidate = Temporal.PlainDate.from({ year, month: birthday.month, day: birthday.day });
  // `from` constrains overflow: 31 April becomes 30 April; only 29 February is a real birthday.
  if (candidate.day !== birthday.day && !(birthday.month === 2 && birthday.day === 29)) {
    return null;
  }
  return candidate;
}

/**
 * Every birthday between `start` (inclusive) and `end` (exclusive), oldest date first. A year
 * before the birth year shows nothing. The birth year itself shows without an age: the date
 * picker starts in the current year, so a birthday saved without changing the year still
 * appears (#2934).
 */
export function birthdayOccurrences(
  birthdays: readonly ContactBirthday[],
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
): BirthdayOccurrence[] {
  const occurrences: BirthdayOccurrence[] = [];
  for (const birthday of birthdays) {
    for (let year = start.year; year <= end.year; year += 1) {
      if (birthday.year !== undefined && year < birthday.year) continue;
      const date = birthdayDateInYear(birthday, year);
      if (!date) continue;
      if (Temporal.PlainDate.compare(date, start) < 0) continue;
      if (Temporal.PlainDate.compare(date, end) >= 0) continue;
      occurrences.push({
        birthday,
        date,
        age:
          birthday.year === undefined || year === birthday.year ? undefined : year - birthday.year,
      });
    }
  }
  return occurrences.sort(
    (a, b) =>
      Temporal.PlainDate.compare(a.date, b.date) || a.birthday.name.localeCompare(b.birthday.name),
  );
}

/** Birthdays on one date. */
export function birthdaysOn(
  birthdays: readonly ContactBirthday[],
  date: Temporal.PlainDate,
): BirthdayOccurrence[] {
  return birthdayOccurrences(birthdays, date, date.add({ days: 1 }));
}

/** "Ada Lovelace (36)", or the name alone without a birth year. */
export function birthdayTitle(occurrence: BirthdayOccurrence): string {
  const { name } = occurrence.birthday;
  return occurrence.age === undefined ? name : `${name} (${occurrence.age})`;
}

/** The contact in the Contacts app. */
export function contactCardHref(cardId: string): string {
  return `/contacts/all/${encodeURIComponent(cardId)}`;
}
