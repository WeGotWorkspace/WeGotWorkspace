import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen } from "storybook/test";
import { withDarkTheme } from "@/branding-playground/dark-theme-story";
import { SettingsPanePlaceholder } from "@/settings-core/src/settings-pane-placeholder";
import { SettingsStoryScope } from "./settings-story-scope";

/**
 * What a Settings panel shows while its pane's code loads (#3272). The bars fade in only
 * when the load is slow; cached panes replace it before it shows.
 */
const meta = {
  title: "Features/Settings/Pane placeholder",
  component: SettingsPanePlaceholder,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <SettingsStoryScope>
        <Story />
      </SettingsStoryScope>
    ),
  ],
} satisfies Meta<typeof SettingsPanePlaceholder>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  play: async () => {
    const status = await screen.findByRole("status");
    await expect(status).toHaveAttribute("aria-busy", "true");
    await expect(status).toHaveTextContent("Loading settings…");
  },
};

export const LoadingDark: Story = {
  decorators: [withDarkTheme],
};
