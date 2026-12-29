import { Temporal } from "@/lib/datetime/temporal";
import { describe, expect, it } from "vitest";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";
import {
  birthdayOccurrences,
  birthdaysOn,
  birthdayTitle,
  contactBirthDate,
  contactBirthdays,
  contactCardHref,
} from "@/lib/contacts-birthdays/contact-birthdays";

function card(
  id: string,
  name: string,
  date: Record<string, unknown> | null,
  book = "default",
  extra: Partial<ContactCard> = {},
): ContactCard {
  return {
    "@type": "Card",
    version: "1.0",
    id,
    uid: id,
    kind: "individual",
    name: { full: name },
    addressBookIds: { [book]: true },
    ...(date ? { anniversaries: { a1: { "@type": "Anniversary", kind: "birth", date } } } : {}),
    ...extra,
  } as unknown as ContactCard;
}

const books = [
  { id: "default", name: "Personal" },
  { id: "group-design", name: "Design" },
] as unknown as AddressBook[];

const date = (iso: string) => Temporal.PlainDate.from(iso);

describe("contactBirthDate", () => {
  it("reads a partial date with and without a year", () => {
    expect(
      contactBirthDate(
        card("a", "Ada", { "@type": "PartialDate", year: 1990, month: 12, day: 10 }),
      ),
    ).toEqual({
      year: 1990,
      month: 12,
      day: 10,
    });
    expect(
      contactBirthDate(card("a", "Ada", { "@type": "PartialDate", month: 12, day: 10 })),
    ).toEqual({
      year: undefined,
      month: 12,
      day: 10,
    });
  });

  it("treats the 1604 placeholder as no year", () => {
    expect(
      contactBirthDate(card("a", "Ada", { year: 1604, month: 3, day: 2 }))?.year,
    ).toBeUndefined();
  });

  it("reads a timestamp as its UTC date", () => {
    expect(
      contactBirthDate(card("a", "Ada", { "@type": "Timestamp", utc: "1985-07-04T00:00:00Z" })),
    ).toEqual({
      year: 1985,
      month: 7,
      day: 4,
    });
  });

  it("returns null without a birthday or with a broken one", () => {
    expect(contactBirthDate(card("a", "Ada", null))).toBeNull();
    expect(contactBirthDate(card("a", "Ada", { month: 13, day: 1 }))).toBeNull();
    expect(contactBirthDate(card("a", "Ada", { "@type": "Timestamp", utc: "nope" }))).toBeNull();
  });

  it("ignores other anniversaries", () => {
    const wedding = card("a", "Ada", null, "default", {
      anniversaries: { w: { "@type": "Anniversary", kind: "wedding", date: { month: 5, day: 5 } } },
    } as unknown as Partial<ContactCard>);
    expect(contactBirthDate(wedding)).toBeNull();
  });
});

describe("contactBirthdays", () => {
  it("skips groups, nameless cards and hidden address books", () => {
    const cards = [
      card("a", "Ada", { month: 1, day: 2 }),
      card("g", "Friends", { month: 1, day: 2 }, "default", {
        kind: "group",
      } as Partial<ContactCard>),
      card("n", "", { month: 1, day: 2 }),
      card("t", "Tim", { month: 1, day: 3 }, "group-design"),
    ];
    expect(contactBirthdays(cards, books).map((b) => b.name)).toEqual(["Ada", "Tim"]);
    expect(contactBirthdays(cards, books, new Set(["group-design"])).map((b) => b.name)).toEqual([
      "Ada",
    ]);
  });

  it("lists the same person with the same birthday once", () => {
    const cards = [
      card("t2", "Tim", { month: 1, day: 3 }, "group-design"),
      card("t1", "tim", { month: 1, day: 3 }, "default"),
    ];
    const result = contactBirthdays(cards, books);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ cardId: "t1", addressBookName: "Personal" });
  });

  it("keeps two people with the same name and day but another birth year", () => {
    const cards = [
      card("a1", "Sam", { year: 1980, month: 1, day: 3 }),
      card("a2", "Sam", { year: 2010, month: 1, day: 3 }, "group-design"),
    ];
    expect(contactBirthdays(cards, books)).toHaveLength(2);
  });

  it("keeps a card in several books while one of them is shown, under that book", () => {
    const shared = card("s", "Sia", { month: 4, day: 5 }, "default", {
      addressBookIds: { default: true, "group-design": true },
    } as Partial<ContactCard>);
    expect(contactBirthdays([shared], books)[0]).toMatchObject({ addressBookName: "Personal" });
    expect(contactBirthdays([shared], books, new Set(["default"]))[0]).toMatchObject({
      addressBookName: "Design",
    });
    expect(contactBirthdays([shared], books, new Set(["default", "group-design"]))).toEqual([]);
  });

  it("keeps two people with the same birthday", () => {
    const cards = [card("a", "Ada", { month: 1, day: 3 }), card("b", "Bob", { month: 1, day: 3 })];
    expect(contactBirthdays(cards, books)).toHaveLength(2);
  });
});

describe("birthdayOccurrences", () => {
  const ada = contactBirthdays(
    [card("a", "Ada Lovelace", { year: 1990, month: 12, day: 10 })],
    books,
  );
  const noYear = contactBirthdays([card("b", "Bob", { month: 1, day: 5 })], books);
  const leap = contactBirthdays([card("l", "Lea", { year: 2000, month: 2, day: 29 })], books);

  it("adds the age reached that year", () => {
    const [occurrence] = birthdayOccurrences(ada, date("2026-12-01"), date("2027-01-01"));
    expect(occurrence.date.toString()).toBe("2026-12-10");
    expect(occurrence.age).toBe(36);
    expect(birthdayTitle(occurrence)).toBe("Ada Lovelace (36)");
  });

  it("shows a birthday without a year by name only, every year", () => {
    const occurrences = birthdayOccurrences(noYear, date("2025-01-01"), date("2027-01-01"));
    expect(occurrences.map((o) => o.date.toString())).toEqual(["2025-01-05", "2026-01-05"]);
    expect(birthdayTitle(occurrences[0])).toBe("Bob");
  });

  it("spans a year boundary", () => {
    const both = [...ada, ...noYear];
    const occurrences = birthdayOccurrences(both, date("2026-12-07"), date("2027-01-12"));
    expect(occurrences.map((o) => o.date.toString())).toEqual(["2026-12-10", "2027-01-05"]);
  });

  it("moves 29 February to 28 February without a leap day", () => {
    expect(birthdaysOn(leap, date("2027-02-28"))[0]?.age).toBe(27);
    expect(birthdaysOn(leap, date("2028-02-29"))[0]?.age).toBe(28);
    expect(birthdaysOn(leap, date("2028-02-28"))).toEqual([]);
  });

  it("shows nothing before the birth year, and no age in the birth year", () => {
    expect(birthdayOccurrences(ada, date("1988-01-01"), date("1990-01-01"))).toEqual([]);
    const [birthYear] = birthdayOccurrences(ada, date("1990-01-01"), date("1991-01-01"));
    expect(birthYear.date.toString()).toBe("1990-12-10");
    expect(birthYear.age).toBeUndefined();
    expect(birthdayTitle(birthYear)).toBe("Ada Lovelace");
  });
});

describe("contactCardHref", () => {
  it("opens the contact in Contacts", () => {
    expect(contactCardHref("a/b")).toBe("/contacts/all/a%2Fb");
  });
});
