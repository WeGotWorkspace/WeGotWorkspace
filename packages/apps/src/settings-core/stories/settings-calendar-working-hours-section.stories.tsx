import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import {
  createMockCalendarWorkingHoursOperations,
  mockCalendarWorkingHours,
} from "@/lib/api/mock/calendar-working-hours";
import type { CalendarWorkingHoursOperations } from "@/lib/api/wgw/calendar-working-hours";
import { calendarWorkingHoursLabels as labels } from "@/settings-core/src/settings-calendar-working-hours-labels";
import { SettingsCalendarWorkingHoursSection } from "@/settings-core/src/settings-calendar-working-hours-section";
import { SettingsStoryScope } from "./settings-story-scope";

const meta = {
  title: "Features/Settings/Panes/Calendar working hours",
  component: SettingsCalendarWorkingHoursSection,
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta<typeof SettingsCalendarWorkingHoursSection>;

export default meta;
type Story = StoryObj<typeof SettingsCalendarWorkingHoursSection>;

function story(operations: CalendarWorkingHoursOperations): Story["render"] {
  return () => (
    <SettingsStoryScope>
      <SettingsCalendarWorkingHoursSection operations={operations} />
    </SettingsStoryScope>
  );
}

/** Never saved: off, only the switch. */
export const Off: Story = {
  render: story(createMockCalendarWorkingHoursOperations()),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("switch", { name: labels.switch })).toBeVisible();
  },
};

/** On: a part-time week in Amsterdam, Wednesday afternoon and the weekend off. */
export const PartTime: Story = {
  render: story(
    createMockCalendarWorkingHoursOperations(
      mockCalendarWorkingHours({
        enabled: true,
        timeZone: "Europe/Amsterdam",
        days: [
          { day: 1, start: "08:30", end: "17:00" },
          { day: 2, start: "08:30", end: "17:00" },
          { day: 3, start: "08:30", end: "12:30" },
          { day: 4, start: "08:30", end: "17:00" },
        ],
      }),
    ),
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByLabelText(labels.start("Monday"))).toBeVisible();
    await expect(canvas.getAllByText(labels.dayOff)).toHaveLength(3);
  },
};
