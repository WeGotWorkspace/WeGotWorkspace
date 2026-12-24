import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, screen, userEvent, within } from "storybook/test";
import { TagEditDialog } from "../src/tag-edit-dialog";

const meta: Meta<typeof TagEditDialog> = {
  title: "UI/Primitives/Tag Edit Dialog",
  component: TagEditDialog,
};

export default meta;
type Story = StoryObj<typeof TagEditDialog>;

const LABELS = {
  title: "Tags",
  description: "Add or remove tags. Changes are saved as you make them.",
  done: "Done",
  add: "New tag",
  addAria: "Add a tag",
  removeAria: (label: string) => `Remove tag ${label}`,
  rejectHint: "Tags use the letters a to z and hyphens.",
};

export const AddAndRemove: Story = {
  render: function AddAndRemoveStory() {
    const [tags, setTags] = useState(["client-a", "review"]);
    return (
      <TagEditDialog
        open
        labels={LABELS}
        tags={tags}
        suggestions={["invoice-2026", "legal"]}
        onAdd={(tag) => setTags((current) => [...current, tag])}
        onRemove={(tag) => setTags((current) => current.filter((item) => item !== tag))}
        onClose={() => undefined}
      />
    );
  },
  play: async () => {
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Remove tag review" }));
    await expect(dialog.queryByText("review")).toBeNull();
    await expect(dialog.getByText("client-a")).toBeTruthy();
  },
};
