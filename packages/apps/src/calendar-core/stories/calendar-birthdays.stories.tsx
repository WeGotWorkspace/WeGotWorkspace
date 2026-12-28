import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import {
  createCalendarAppBootstrap,
  MOCK_CALENDAR_ANCHOR,
} from "@/lib/api/mock/calendar-bootstrap";
import { createCalendarBirthdaysFixture } from "@/calendar-core/src/calendar-birthdays-fixture";
import { CALENDAR_VIEW_PREFS_STORAGE_KEY } from "@/calendar-core/src/calendar-view-prefs";
import { CalendarWorkspace } from "@/calendar-core/src/calendar-workspace";
import {
  calendarStaticSurfaceFor,
  calendarStoryOperations,
} from "@/calendar-core/stories/calendar-story-shared";

function collectEventCardSummaries(root: ParentNode): string[] {
  const summaries: string[] = [];
  const visit = (node: ParentNode) => {
    for (const el of node.querySelectorAll("event-card, all-day-event")) {
      const summary = (el as HTMLElement & { summary?: string }).summary;
      if (typeof summary === "string") summaries.push(summary);
    }
    for (const el of node.querySelectorAll("*")) {
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(root);
  return summaries;
}

const bootstrap = createCalendarAppBootstrap();

const meta: Meta<typeof CalendarWorkspace> = {
  title: "Features/Calendar/Birthdays",
  component: CalendarWorkspace,
  parameters: { layout: "fullscreen" },
  args: {
    ...bootstrap,
    operations: calendarStoryOperations,
    surface: calendarStaticSurfaceFor(bootstrap),
    initialAnchor: MOCK_CALENDAR_ANCHOR,
    contactsBootstrap: createCalendarBirthdaysFixture(),
    onOpenContact: () => {},
  },
  beforeEach: () => {
    window.localStorage.removeItem(CALENDAR_VIEW_PREFS_STORAGE_KEY);
  },
};

export default meta;
type Story = StoryObj<typeof CalendarWorkspace>;

/** Week of the anchor: Ada with her age, Bob without a year, Dirk from Design; hide and show. */
export const Week: Story = {
  tags: ["vitest-ci"],
  args: { initialView: "week" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "Other" })).toBeTruthy();
    await waitFor(() => {
      const summaries = collectEventCardSummaries(canvasElement);
      expect(summaries).toContain("Ada Lovelace (43)");
      expect(summaries).toContain("Bob Visser");
      expect(summaries).toContain("Dirk de Vries (48)");
    });
    // The copy of Ada in the Design address book shows once.
    expect(
      collectEventCardSummaries(canvasElement).filter((s) => s === "Ada Lovelace (43)"),
    ).toHaveLength(1);
    await userEvent.click(canvas.getByRole("checkbox", { name: "Hide Birthdays" }));
    await waitFor(() =>
      expect(collectEventCardSummaries(canvasElement)).not.toContain("Ada Lovelace (43)"),
    );
    await userEvent.click(canvas.getByRole("checkbox", { name: "Show Birthdays" }));
    await waitFor(() =>
      expect(collectEventCardSummaries(canvasElement)).toContain("Ada Lovelace (43)"),
    );
  },
};

export const Month: Story = { args: { initialView: "month" } };

export const Year: Story = { args: { initialView: "year" } };

export const List: Story = { args: { initialView: "week", initialPresentation: "list" } };
