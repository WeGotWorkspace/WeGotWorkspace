import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { MAIL_PREFS_DEFAULT, writeMailPrefs } from "@/lib/mail-prefs";
import { createMailSeedData } from "@/lib/api/mock/mail-seed";
import { createMemoryMailImageSenders } from "@/lib/mail/mail-image-senders";
import { SettingsMailPane } from "@/settings-core/src/settings-mail-pane";
import { SettingsStoryScope } from "./settings-story-scope";

const accounts = createMailSeedData().accounts;

const meta = {
  title: "Features/Mail/Settings pane",
  component: SettingsMailPane,
  parameters: { layout: "padded" },
  args: { accounts, imageSenders: createMemoryMailImageSenders() },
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

/** Defaults: conversations on, remote images ask, no signatures, no senders yet. */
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

/** Remote images ⋮ → Edit allowed senders…: the senders whose images always load; × removes one. */
export const ImageSenders: Story = {
  tags: ["vitest-ci"],
  args: {
    imageSenders: createMemoryMailImageSenders(["news@shop.example", "editor@fieldnotes.example"]),
  },
  beforeEach: () => {
    writeMailPrefs(MAIL_PREFS_DEFAULT);
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "More options: Remote images" }));
    await userEvent.click(await page.findByRole("menuitem", { name: "Edit allowed senders…" }));
    const dialog = within(await page.findByRole("dialog", { name: "Allowed senders" }));
    await userEvent.click(
      await dialog.findByRole("button", { name: "Stop loading images from news@shop.example" }),
    );
    await expect(dialog.queryByText("news@shop.example")).not.toBeInTheDocument();
    await expect(dialog.getByText("editor@fieldnotes.example")).toBeInTheDocument();
    await expect(args.imageSenders?.getSnapshot().senders.map((s) => s.address)).toEqual([
      "editor@fieldnotes.example",
    ]);
  },
};
