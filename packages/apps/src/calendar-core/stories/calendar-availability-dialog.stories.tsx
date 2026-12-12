import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { CalendarAvailabilityDialog } from "@/calendar-core/src/calendar-availability-dialog";
import { calendarAvailabilityLinkLabels as labels } from "@/calendar-core/src/calendar-availability-link-labels";
import { createMockCalendarAvailabilityPublicLinkOperations } from "@/lib/api/mock/calendar-availability-public-link";
import { TooltipProvider } from "@/ui/tooltip";
import "@/calendar-core/src/calendar-workspace.css";

const linkOn = {
  enabled: true,
  followDetails: false,
  httpsUrl: "https://workspace.example/api/v1/calendars/availability/feeds/k3x9q2m7a1",
  webcalUrl: "webcal://workspace.example/api/v1/calendars/availability/feeds/k3x9q2m7a1",
};

const meta: Meta<typeof CalendarAvailabilityDialog> = {
  title: "Features/Calendar/AvailabilityDialog",
  component: CalendarAvailabilityDialog,
  args: { open: true, onClose: fn() },
  render: (args) => (
    <TooltipProvider>
      <div className="calendar-workspace">
        <CalendarAvailabilityDialog {...args} />
      </div>
    </TooltipProvider>
  ),
};

export default meta;
type Story = StoryObj<typeof CalendarAvailabilityDialog>;

/** Opened from the pencil on your own Team availability row: the public link is off. */
export const LinkOff: Story = {
  tags: ["vitest-ci"],
  args: { publicLinkOperations: createMockCalendarAvailabilityPublicLinkOperations() },
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByRole("switch", { name: labels.publicLink })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(body.queryByRole("switch", { name: labels.busyOnly })).toBeNull();
  },
};

/** Link on, Busy only (the default): the address, copy, Regenerate URL. */
export const LinkOnBusyOnly: Story = {
  tags: ["vitest-ci"],
  args: { publicLinkOperations: createMockCalendarAvailabilityPublicLinkOperations(linkOn) },
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByRole("textbox", { name: labels.publicLinkAddress })).toHaveValue(
      linkOn.httpsUrl,
    );
    await expect(body.getByRole("switch", { name: labels.busyOnly })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  },
};

/** Busy only off: the link follows the per-calendar detail choices. */
export const FollowingDetailChoices: Story = {
  args: {
    publicLinkOperations: createMockCalendarAvailabilityPublicLinkOperations({
      ...linkOn,
      followDetails: true,
    }),
  },
};

/** Turning the link off asks first. */
export const TurnOffAsksFirst: Story = {
  args: { publicLinkOperations: createMockCalendarAvailabilityPublicLinkOperations(linkOn) },
  play: async () => {
    const body = within(document.body);
    await userEvent.click(await body.findByRole("switch", { name: labels.publicLink }));
    await expect(await body.findByText(labels.turnOffTitle)).toBeInTheDocument();
  },
};
