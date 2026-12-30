import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@/lib/datetime/temporal";
import { createCalendarAppBootstrap } from "@/lib/api/mock/calendar-bootstrap";
import { calendarEventsToEngineMap } from "@/calendar-core/src/calendar-event-model";
import type { AgendaDay } from "@/lib/calendar-elements/utils/agenda-days";
import {
  TEST_VIEWPORT_ATTR,
  installListLayoutStubs,
} from "@/workspace-list/src/workspace-list-test-layout";
import {
  CalendarEventList,
  calendarEventListEntries,
  calendarEventListFocusKey,
  calendarPeriodDays,
} from "@/calendar-core/src/calendar-event-list";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => cleanup());

const bootstrap = createCalendarAppBootstrap();
const events = calendarEventsToEngineMap(bootstrap.data.events, {
  sessionEmail: bootstrap.session.user.email,
  calendars: bootstrap.data.calendars,
});
const week = {
  start: Temporal.PlainDate.from("2033-01-12"),
  end: Temporal.PlainDate.from("2033-01-14"),
};

describe("calendarPeriodDays", () => {
  it("lists the shown calendars' occurrences in the range, by day", () => {
    const days = calendarPeriodDays(events, ["work", "default"], week, "UTC");
    expect(days.map((day) => day.date.toString())).toEqual(["2033-01-12", "2033-01-13"]);
    const titles = days[0]!.items.map((item) => item.event.data.summary);
    expect(titles).toEqual(expect.arrayContaining(["Lunch?", "Design review"]));
    expect(days.flatMap((day) => day.items.map((item) => item.event.calendarId))).not.toContain(
      "family",
    );
  });

  it("is empty without a shown calendar", () => {
    expect(calendarPeriodDays(events, [], week, "UTC")).toEqual([]);
  });
});

describe("CalendarEventList", () => {
  const days = calendarPeriodDays(events, ["work"], week, "UTC");

  it("shows each row's start with its end under it", () => {
    const { container } = render(
      <CalendarEventList
        days={days}
        calendars={bootstrap.data.calendars}
        locale="en-GB"
        onItemClick={vi.fn()}
        emptyLabel="No events"
        untitledLabel="Untitled"
      />,
    );
    const review = [...container.querySelectorAll("[data-list-item-id]")].find((row) =>
      row.textContent?.includes("Design review"),
    );
    expect(review?.querySelector(".list-item__date")?.firstChild?.textContent).toBe("14:00");
    expect(review?.querySelector(".list-item__date-below")?.textContent).toMatch(/^\d\d:\d\d$/);
  });

  it("puts one row in the Tab order: the open event", () => {
    const activeKey = days[0]!.items.at(-1)!.id;
    const { container } = render(
      <CalendarEventList
        days={days}
        calendars={bootstrap.data.calendars}
        locale="en-GB"
        activeKey={activeKey}
        onItemClick={vi.fn()}
        emptyLabel="No events"
        untitledLabel="Untitled"
      />,
    );
    const stops = container.querySelectorAll('[data-list-item-focus][tabindex="0"]');
    expect([...stops].map((row) => row.getAttribute("data-list-item-id"))).toEqual([activeKey]);
  });

  it("hands a row click to the selection with its occurrence key", () => {
    const onItemClick = vi.fn();
    const { container } = render(
      <CalendarEventList
        days={days}
        calendars={bootstrap.data.calendars}
        locale="en-GB"
        onItemClick={onItemClick}
        emptyLabel="No events"
        untitledLabel="Untitled"
      />,
    );
    const first = container.querySelector<HTMLElement>("[data-list-item-id]");
    fireEvent.click(first!, { metaKey: true });
    expect(onItemClick).toHaveBeenCalledWith(days[0]!.items[0]!.id, expect.anything());
  });

  it("says so when the range has no events", () => {
    const { getByText } = render(
      <CalendarEventList
        days={[]}
        calendars={[]}
        locale="en-GB"
        onItemClick={vi.fn()}
        emptyLabel="No events"
        untitledLabel="Untitled"
      />,
    );
    expect(getByText("No events")).toBeTruthy();
  });

  it("shows a video icon on rows whose event has a meeting URL", () => {
    const withMeeting = calendarPeriodDays(events, ["work", "default"], week, "UTC").map((day) => ({
      ...day,
      items: day.items.map((item) =>
        item.event.data.summary === "Design review"
          ? { ...item, event: { ...item.event, data: { ...item.event.data, hasMeeting: true } } }
          : item,
      ),
    }));
    const { container } = render(
      <CalendarEventList
        days={withMeeting}
        calendars={bootstrap.data.calendars}
        locale="en-GB"
        onItemClick={vi.fn()}
        emptyLabel="No events"
        untitledLabel="Untitled"
      />,
    );
    const rows = [...container.querySelectorAll("[data-list-item-id]")];
    const review = rows.find((row) => row.textContent?.includes("Design review"));
    const other = rows.find((row) => !row.textContent?.includes("Design review"));
    expect(review?.querySelector("svg.lucide-video")).not.toBeNull();
    expect(other?.querySelector("svg.lucide-video")).toBeNull();
  });

  describe("in a scroller (windowed above 80 rows)", () => {
    beforeEach(() => installListLayoutStubs(600));
    afterEach(() => vi.restoreAllMocks());

    const renderInScroller = (list: ReactNode) =>
      render(
        <div style={{ overflowY: "auto" }} {...{ [TEST_VIEWPORT_ATTR]: "" }}>
          {list}
        </div>,
      );

    /** `count` copies of a real row, four a day from 2033-02-01, each with its own key. */
    function manyDays(count: number): AgendaDay[] {
      const template = days[0]!.items[0]!;
      const out: AgendaDay[] = [];
      for (let index = 0; index < count; index += 1) {
        const date = Temporal.PlainDate.from("2033-02-01").add({ days: Math.floor(index / 4) });
        if (index % 4 === 0) out.push({ date, items: [] });
        out.at(-1)!.items.push({ ...template, id: `event-${index}`, displayDate: date });
      }
      return out;
    }

    it("mounts only the rows near the viewport of a long range, headings included", () => {
      const long = manyDays(200);
      const { container } = renderInScroller(
        <CalendarEventList
          days={long}
          calendars={bootstrap.data.calendars}
          locale="en-GB"
          onItemClick={vi.fn()}
          emptyLabel="No events"
          untitledLabel="Untitled"
        />,
      );
      const list = container.querySelector("[data-workspace-list-rows]")!;
      // 200 rows under 50 day headings.
      expect(list.getAttribute("data-workspace-list-rows")).toBe("250");
      const mounted = container.querySelectorAll("[data-list-item-id]").length;
      expect(mounted).toBeGreaterThan(0);
      expect(mounted).toBeLessThan(50);
      // Each mounted day keeps its heading in its own section.
      const firstSection = container.querySelector("section")!;
      expect(firstSection.getAttribute("aria-labelledby")).toBe(
        "calendar-event-list-day-2033-02-01",
      );
      expect(firstSection.querySelector("#calendar-event-list-day-2033-02-01")).not.toBeNull();
    });

    it("keeps the open event mounted, with its day heading, when it is far down the list", () => {
      const long = manyDays(200);
      const { container } = renderInScroller(
        <CalendarEventList
          days={long}
          calendars={bootstrap.data.calendars}
          locale="en-GB"
          activeKey="event-199"
          onItemClick={vi.fn()}
          emptyLabel="No events"
          untitledLabel="Untitled"
        />,
      );
      const row = container.querySelector('[data-list-item-id="event-199"]');
      expect(row).not.toBeNull();
      expect(row!.closest("section")?.getAttribute("aria-labelledby")).toBe(
        `calendar-event-list-day-${long.at(-1)!.date.toString()}`,
      );
    });
  });
});

describe("calendarEventListEntries", () => {
  it("puts each day heading before its rows, with a key unique to every row", () => {
    const item = calendarPeriodDays(events, ["work"], week, "UTC")[0]!.items[0]!;
    const spanning: AgendaDay[] = [
      { date: Temporal.PlainDate.from("2033-03-01"), items: [item] },
      { date: Temporal.PlainDate.from("2033-03-02"), items: [item] },
    ];
    const entries = calendarEventListEntries(spanning);
    expect(entries.map((entry) => entry.kind)).toEqual(["day", "item", "day", "item"]);
    // The first row of a multi-day event carries its occurrence key; later days add theirs.
    expect(entries[1]!.key).toBe(item.id);
    expect(entries[3]!.key).toBe(`${item.id}@2033-03-02`);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(entries.length);
  });
});

describe("calendarEventListFocusKey", () => {
  const item = calendarPeriodDays(events, ["work"], week, "UTC")[0]!.items[0]!;
  const entries = calendarEventListEntries([
    { date: Temporal.PlainDate.from("2033-03-01"), items: [{ ...item, id: "a" }] },
    { date: Temporal.PlainDate.from("2033-03-02"), items: [{ ...item, id: "b" }] },
  ]);

  it("is the open event, else the first picked row, else the first row", () => {
    expect(calendarEventListFocusKey(entries, "b", [])).toBe("b");
    expect(calendarEventListFocusKey(entries, "", ["gone", "b"])).toBe("b");
    expect(calendarEventListFocusKey(entries, "gone", [])).toBe("a");
    expect(calendarEventListFocusKey([], "", [])).toBeUndefined();
  });
});
