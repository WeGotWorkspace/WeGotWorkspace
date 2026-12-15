import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { SheetsVersionBody } from "@/sheets-core/src/version-diff/sheets-version-body";

const OLDER = "item,price\ntea,2\ncake,3\npie,5\n";
const NEWER = "item,price\ntea,2\ncake,4\npie,5\nsoup,6\n";

/**
 * A spreadsheet version in version history (Epic #2399): the editor's grid, read-only, with
 * the changed cell and the added row green and a summary of what changed.
 */
const meta = {
  title: "Features/Sheets/Version body",
  component: SheetsVersionBody,
  tags: ["vitest-ci"],
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      // Inside the Sheets workspace, as in the app: the body uses its frame classes.
      <div className="sheets-workspace" style={{ height: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SheetsVersionBody>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Changed: Story = {
  args: { newer: NEWER, older: OLDER, plainCsv: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("1 cell changed · 1 row added")).toBeInTheDocument();
  },
};

/** The oldest version: nothing to compare with, so nothing is marked. */
export const NoPrevious: Story = {
  args: { newer: OLDER, older: null, plainCsv: true },
};
