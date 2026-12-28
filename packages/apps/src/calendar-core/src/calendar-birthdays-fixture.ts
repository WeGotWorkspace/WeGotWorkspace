import type { AddressBook, ContactCard, ContactsUIData } from "@/lib/models/contacts-types";

function person(
  id: string,
  full: string,
  book: string,
  date: { year?: number; month: number; day: number },
): ContactCard {
  return {
    "@type": "Card",
    version: "1.0",
    id,
    uid: id,
    kind: "individual",
    name: { full },
    addressBookIds: { [book]: true },
    anniversaries: {
      birth: { "@type": "Anniversary", kind: "birth", date: { "@type": "PartialDate", ...date } },
    },
  } as unknown as ContactCard;
}

/**
 * Contacts with birthdays in the week of the mock calendar anchor (2033-01-12): one with a
 * birth year, one without, one in a Team address book, and a copy that must show once.
 */
export function createCalendarBirthdaysFixture(): ContactsUIData {
  const addressBooks = [
    { id: "default", name: "Personal" },
    { id: "group-design", name: "Design" },
  ] as unknown as AddressBook[];
  return {
    addressBooks,
    cards: [
      person("ada", "Ada Lovelace", "default", { year: 1990, month: 1, day: 12 }),
      person("bob", "Bob Visser", "default", { month: 1, day: 14 }),
      person("dirk", "Dirk de Vries", "group-design", { year: 1985, month: 1, day: 10 }),
      person("ada-copy", "Ada Lovelace", "group-design", { year: 1990, month: 1, day: 12 }),
    ],
  };
}
