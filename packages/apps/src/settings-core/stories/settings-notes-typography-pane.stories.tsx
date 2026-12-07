import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { writeNotesFonts } from "@/lib/notes-fonts";
import { SettingsNotesTypographyPane } from "@/settings-core/src/settings-default-collection-pane";
import { SettingsStoryScope } from "./settings-story-scope";

const meta = {
  title: "Features/Settings/Notes typography",
  component: SettingsNotesTypographyPane,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <SettingsStoryScope>
        <Story />
      </SettingsStoryScope>
    ),
  ],
} satisfies Meta<typeof SettingsNotesTypographyPane>;

export default meta;

type Story = StoryObj<typeof meta>;

/** The faces and line height every note reads in. */
export const Default: Story = {
  beforeEach: () => {
    writeNotesFonts({ headings: "jakarta", body: "jakarta", bodyLineHeight: "comfortable" });
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("combobox", { name: "Heading font" })).toHaveTextContent(
      "Plus Jakarta Sans",
    );
    await expect(canvas.getByRole("combobox", { name: "Body line height" })).toHaveTextContent(
      "Comfortable",
    );
  },
};
