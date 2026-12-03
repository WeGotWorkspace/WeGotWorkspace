import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { CollabTextarea } from "@/note-detail-view/src/collab-text-field";
import "@/note-detail-view/src/note-detail-view.css";

const FIELD = { key: "plain-body", selectionField: "plainBodySelection" };

function Demo({ singleLine = false }: { singleLine?: boolean }) {
  const [value, setValue] = useState("Hello");
  return (
    <CollabTextarea
      aria-label="Text"
      value={value}
      field={FIELD}
      singleLine={singleLine}
      onChange={setValue}
    />
  );
}

/**
 * A plain-text field for a shared document: a normal controlled textarea on its own, and bound to
 * a `Y.Text` with other people's carets inside a live room (Mail drafts, Tasks notes).
 */
const meta = {
  title: "Features/Notes/Collab Textarea",
  component: CollabTextarea,
  tags: ["autodocs", "vitest-ci"],
} satisfies Meta<typeof CollabTextarea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OutsideALiveRoom: Story = {
  args: { value: "", field: FIELD, onChange: () => undefined },
  render: () => <Demo />,
  play: async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole("textbox", { name: "Text" });
    await userEvent.type(field, " world");
    await expect(field).toHaveValue("Hello world");
  },
};

export const SingleLine: Story = {
  args: { value: "", field: FIELD, onChange: () => undefined },
  render: () => <Demo singleLine />,
  play: async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole("textbox", { name: "Text" });
    await userEvent.type(field, "{Enter}!");
    await expect(field).toHaveValue("Hello!");
  },
};
