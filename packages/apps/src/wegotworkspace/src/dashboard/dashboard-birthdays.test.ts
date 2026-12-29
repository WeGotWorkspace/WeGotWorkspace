import { Temporal } from "@/lib/datetime/temporal";
import { describe, expect, it } from "vitest";
import type { ContactBirthday } from "@/lib/contacts-birthdays/contact-birthdays";
import { birthdayRows, localDate } from "@/wegotworkspace/src/dashboard/dashboard-birthdays";

const birthdays: ContactBirthday[] = [
  {
    cardId: "ada",
    addressBookId: "default",
    addressBookName: "Personal",
    name: "Ada Lovelace",
    month: 12,
    day: 18,
    year: 1990,
  },
  {
    cardId: "bob",
    addressBookId: "group-design",
    addressBookName: "Design",
    name: "Bob",
    month: 12,
    day: 18,
  },
  {
    cardId: "cy",
    addressBookId: "default",
    addressBookName: "Personal",
    name: "Cy",
    month: 12,
    day: 19,
  },
];

describe("birthdayRows", () => {
  it("lists today's birthdays with the age when known, opening the contact", () => {
    const rows = birthdayRows(birthdays, Temporal.PlainDate.from("2026-12-18"));
    expect(rows).toEqual([
      {
        id: "birthday:ada",
        title: "Ada Lovelace",
        detail: "Turns 36",
        href: "/contacts/all/ada",
        appId: "contacts",
        source: { label: "Personal", color: "#ec4899" },
      },
      expect.objectContaining({
        id: "birthday:bob",
        detail: "Birthday",
        source: expect.objectContaining({ label: "Design" }),
      }),
    ]);
  });

  it("is empty on a day without birthdays", () => {
    expect(birthdayRows(birthdays, Temporal.PlainDate.from("2026-12-20"))).toEqual([]);
  });

  it("uses the local calendar date of the clock", () => {
    expect(localDate(new Date(2026, 11, 18, 23, 59)).toString()).toBe("2026-12-18");
  });
});
