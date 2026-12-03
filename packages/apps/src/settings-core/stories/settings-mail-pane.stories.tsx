import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { MAIL_PREFS_DEFAULT, writeMailPrefs } from "@/lib/mail-prefs";
import { createMailSeedData } from "@/lib/api/mock/mail-seed";
import { SettingsMailPane } from "@/settings-core/src/settings-mail-pane";
import { SettingsStoryScope } from "./settings-story-scope";

const accounts = createMailSeedData().accounts;

const meta = {
  title: "Features/Settings/Mail pane",
  component: SettingsMailPane,
  parameters: { layout: "padded" },
  args: { accounts },
  decorators: [
    (Story) => (
      <SettingsStoryScope>
        <Story />
      </SettingsStoryScope>
    ),
  ],
} satisfies Meta<typeof SettingsMailPane>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Defaults: conversations on, remote images never, no signatures. */
export const Default: Story = {
  tags: ["vitest-ci"],
  beforeEach: () => {
    writeMailPrefs(MAIL_PREFS_DEFAULT);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const threaded = canvas.getByRole("switch", { name: "Group messages into conversations" });
    await expect(threaded).toBeChecked();
    await userEvent.click(threaded);
    await expect(threaded).not.toBeChecked();
  },
};
