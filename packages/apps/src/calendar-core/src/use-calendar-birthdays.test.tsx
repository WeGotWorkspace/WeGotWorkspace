import { Temporal } from "@/lib/datetime/temporal";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { CalendarBirthdaysSidebar } from "@/calendar-core/src/calendar-birthdays-sidebar";
import { defaultCalendarLabels } from "@/calendar-core/src/calendar-labels";
import {
  CALENDAR_VIEW_PREFS_STORAGE_KEY,
  calendarViewPrefs,
} from "@/calendar-core/src/calendar-view-prefs";
import {
  useCalendarBirthdays,
  useCalendarBirthdaysHidden,
  type CalendarBirthdaysArgs,
} from "@/calendar-core/src/use-calendar-birthdays";
import { PROJECT_FILTER_STORAGE_KEY } from "@/lib/projects/project-filter";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";
import { createSharedStore } from "@/lib/offline/core/shared-store";

function card(id: string, name: string, book: string): ContactCard {
  return {
    "@type": "Card",
    version: "1.0",
    id,
    uid: id,
    kind: "individual",
    name: { full: name },
    addressBookIds: { [book]: true },
    anniversaries: {
      b: {
        "@type": "Anniversary",
        kind: "birth",
        date: { "@type": "PartialDate", month: 12, day: 10 },
      },
    },
  } as unknown as ContactCard;
}

const addressBooks = [
  { id: "default", name: "Personal" },
  { id: "group-design", name: "Design" },
  { id: "group-sales", name: "Sales" },
] as unknown as AddressBook[];

const cards = [
  card("me", "Mia", "default"),
  card("de", "Dirk", "group-design"),
  card("sa", "Sam", "group-sales"),
];

const range = {
  start: Temporal.PlainDate.from("2026-12-07"),
  end: Temporal.PlainDate.from("2026-12-14"),
};

const contactsOf = (list: ContactCard[], books: AddressBook[] = addressBooks) =>
  createSharedStore({ cards: list, addressBooks: books, cacheComplete: false });

function names(args: Partial<CalendarBirthdaysArgs> = {}) {
  const contacts = contactsOf(cards);
  const { result } = renderHook(() =>
    useCalendarBirthdays({
      contacts,
      hidden: false,
      range,
      online: true,
      contactsCacheComplete: false,
      ...args,
    }),
  );
  return result.current.markers.map((marker) => marker.occurrence.birthday.name);
}

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PROJECT_FILTER_STORAGE_KEY);
  window.localStorage.removeItem(CALENDAR_VIEW_PREFS_STORAGE_KEY);
});

describe("useCalendarBirthdays", () => {
  it("shows every address book under All", () => {
    expect(names()).toEqual(["Dirk", "Mia", "Sam"]);
  });

  it("keeps only non-Team address books under Personal", () => {
    window.localStorage.setItem(PROJECT_FILTER_STORAGE_KEY, "personal");
    expect(names()).toEqual(["Mia"]);
  });

  it("keeps only the Team's address book under a Team", () => {
    window.localStorage.setItem(PROJECT_FILTER_STORAGE_KEY, "t:design");
    expect(names()).toEqual(["Dirk"]);
  });

  it("keeps the overlay, and renders nothing, for a sync page without a birthday in view (#3270)", () => {
    const contacts = contactsOf(cards);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useCalendarBirthdays({
        contacts,
        hidden: false,
        range,
        online: true,
        contactsCacheComplete: true,
      });
    });
    const before = result.current;
    const rendersBefore = renders;
    const june = card("ju", "June", "default");
    (june.anniversaries!.b as { date: { month: number } }).date.month = 6;
    act(() => contacts.set({ cards: [...cards, june], addressBooks, cacheComplete: true }));
    expect(result.current).toBe(before);
    expect(renders).toBe(rendersBefore);

    act(() =>
      contacts.set({
        cards: [...cards, june, card("de2", "Dana", "default")],
        addressBooks,
        cacheComplete: true,
      }),
    );
    expect(result.current.markers.map((marker) => marker.occurrence.birthday.name)).toContain(
      "Dana",
    );
  });

  it("picks up a renamed address book for the same birthdays", () => {
    const contacts = contactsOf(cards);
    const { result } = renderHook(() =>
      useCalendarBirthdays({
        contacts,
        hidden: false,
        range,
        online: true,
        contactsCacheComplete: true,
      }),
    );
    const bookOf = (name: string) =>
      result.current.markers.find((marker) => marker.occurrence.birthday.name === name)!.occurrence
        .birthday.addressBookName;
    expect(bookOf("Mia")).toBe("Personal");
    act(() =>
      contacts.set({
        cards,
        addressBooks: [
          { id: "default", name: "Family" },
          ...addressBooks.slice(1),
        ] as unknown as AddressBook[],
        cacheComplete: true,
      }),
    );
    expect(bookOf("Mia")).toBe("Family");
  });

  it("picks up a card that moved to another address book, with the same birthday", () => {
    const contacts = contactsOf(cards);
    const { result } = renderHook(() =>
      useCalendarBirthdays({
        contacts,
        hidden: false,
        range,
        online: true,
        contactsCacheComplete: true,
      }),
    );
    const moved = cards.map((entry) =>
      entry.id === "sa" ? { ...entry, addressBookIds: { "group-design": true } } : entry,
    ) as ContactCard[];
    act(() => contacts.set({ cards: moved, addressBooks, cacheComplete: true }));
    const sam = result.current.markers.find((marker) => marker.occurrence.birthday.name === "Sam");
    expect(sam?.occurrence.birthday.addressBookId).toBe("group-design");
    expect(sam?.occurrence.birthday.addressBookName).toBe("Design");
  });

  it("paints nothing while hidden", () => {
    expect(names({ hidden: true })).toEqual([]);
  });

  it("asks for the shared Contacts download until the cache is finished, only when shown and online", () => {
    const start = vi.fn();
    names({ contacts: contactsOf([]), startContactsDownload: start, hidden: true });
    names({ contacts: contactsOf([]), startContactsDownload: start, online: false });
    names({ startContactsDownload: start, contactsCacheComplete: true });
    expect(start).not.toHaveBeenCalled();
    const empty = contactsOf([], []);
    const { rerender } = renderHook(() =>
      useCalendarBirthdays({
        contacts: empty,
        hidden: false,
        range,
        online: true,
        contactsCacheComplete: false,
        startContactsDownload: start,
      }),
    );
    rerender();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("resumes an unfinished download when some cards are already cached", () => {
    const start = vi.fn();
    names({ startContactsDownload: start, contactsCacheComplete: false });
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe("useCalendarBirthdaysHidden", () => {
  it("is shown by default and remembers a hide on this device", () => {
    const { result } = renderHook(() => useCalendarBirthdaysHidden());
    expect(result.current.birthdaysHidden).toBe(false);
    act(() => result.current.toggleBirthdaysHidden());
    expect(result.current.birthdaysHidden).toBe(true);
    expect(calendarViewPrefs.read()?.birthdaysHidden).toBe(true);
    const again = renderHook(() => useCalendarBirthdaysHidden());
    expect(again.result.current.birthdaysHidden).toBe(true);
  });
});

describe("CalendarBirthdaysSidebar", () => {
  it("toggles Birthdays from its checkbox and is never a create-target", () => {
    const onToggleVisibility = vi.fn();
    render(
      <TooltipProvider delayDuration={0}>
        <CalendarBirthdaysSidebar
          hidden={false}
          onToggleVisibility={onToggleVisibility}
          labels={defaultCalendarLabels}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Other")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide Birthdays" }));
    expect(onToggleVisibility).toHaveBeenCalledTimes(1);
    const row = screen.getByText("Birthdays").closest(".calendar-sidebar-row");
    expect(row?.className).not.toMatch(/calendar-sidebar-row--selected/);
    expect(row?.querySelector(".calendar-sidebar-row__edit")).toBeNull();
  });
});
