import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { readMeetLowData, writeMeetLowData } from "@/lib/meet-low-data";
import { SettingsMeetPane } from "@/settings-core/src/settings-meet-pane";
import { SettingsStoryScope } from "./settings-story-scope";

const meta = {
  title: "Features/Settings/Meet pane",
  component: SettingsMeetPane,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <SettingsStoryScope>
        <Story />
      </SettingsStoryScope>
    ),
  ],
} satisfies Meta<typeof SettingsMeetPane>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Low data mode off; the switch saves itself (preferences autosave, no Save button). */
export const Default: Story = {
  beforeEach: () => {
    writeMeetLowData(false);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole("button", { name: "Save" })).toBeNull();
    const toggle = canvas.getByRole("switch", { name: "Low data mode" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.click(toggle);
    await waitFor(() => expect(readMeetLowData()).toBe(true));
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  },
};
