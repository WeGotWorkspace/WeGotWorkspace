import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent } from "storybook/test";
import { TagRenameDialog, type TagRenameDialogLabels } from "../src/tag-rename-dialog";

const LABELS: TagRenameDialogLabels = {
  renameTagTitle: "Edit tag",
  renameTagDescription: "Renames the tag everywhere you can edit.",
  renameTagNameLabel: "Tag name",
  renameTagConfirm: "Rename",
  dialogCancel: "Cancel",
  tagCharsetHint: "Use letters a–z and -",
  renameTagMergeHint: (tag) => `“${tag}” already exists. The two tags will be merged.`,
};

const meta: Meta<typeof TagRenameDialog> = {
  title: "UI/Primitives/Tag Rename Dialog",
  component: TagRenameDialog,
  args: {
    open: true,
    tag: "client-a",
    existingTags: ["client-a", "waiting"],
    labels: LABELS,
    onClose: fn(),
    onRename: fn(),
  },
};

export default meta;
type Story = StoryObj<typeof TagRenameDialog>;

export const Default: Story = {
  tags: ["vitest-ci"],
  play: async () => {
    const input = await screen.findByRole("textbox", { name: "Tag name" });
    await expect(input).toHaveValue("client-a");
    await expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled();
  },
};

export const MergeAndRename: Story = {
  tags: ["vitest-ci"],
  play: async ({ args }) => {
    const input = await screen.findByRole("textbox", { name: "Tag name" });
    await userEvent.clear(input);
    await userEvent.type(input, "waiting");
    await expect(
      screen.getByText("“waiting” already exists. The two tags will be merged."),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    await expect(args.onRename).toHaveBeenCalledWith("waiting");
  },
};
