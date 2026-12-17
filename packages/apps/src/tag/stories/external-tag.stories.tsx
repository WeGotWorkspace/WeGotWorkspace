import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ExternalTag } from "../src/external-tag";

const meta: Meta<typeof ExternalTag> = {
  title: "UI/Primitives/External Tag",
  component: ExternalTag,
};

export default meta;
type Story = StoryObj<typeof ExternalTag>;

/** A grey "External" after the name of a guest or someone from another workspace. */
export const AfterAName: Story = {
  render: () => (
    <p className="flex items-center gap-2 text-sm">
      Gina Outside <ExternalTag username="gst-abc123" />
    </p>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("External")).toBeTruthy();
  },
};

/** A colleague gets no tag. */
export const Colleague: Story = {
  render: () => (
    <p className="flex items-center gap-2 text-sm">
      Sam Rivera <ExternalTag username="sam" />
    </p>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByText("External")).toBeNull();
  },
};
