import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { AdminStoragePane } from "@/admin-core/src/admin-storage-pane";
import { MOCK_ADMIN_STORAGE } from "@/admin-core/src/admin-mock-operations";
import { AdminStoryScope } from "@/admin-core/stories/admin-story-scope";

const meta = {
  title: "Features/Admin/Panes/Storage",
  component: AdminStoragePane,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AdminStoragePane>;

export default meta;
type Story = StoryObj<typeof AdminStoragePane>;

export const Default: Story = {
  tags: ["vitest-ci"],
  render: () => (
    <AdminStoryScope>
      <AdminStoragePane storage={MOCK_ADMIN_STORAGE} showCapacity />
    </AdminStoryScope>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("4.2")).toBeInTheDocument();
    await expect(canvas.getByText("1,204")).toBeInTheDocument();
    await expect(canvas.getByText("2.1 GB")).toBeInTheDocument();
  },
};

export const SharedHosting: Story = {
  render: () => (
    <AdminStoryScope>
      <AdminStoragePane storage={MOCK_ADMIN_STORAGE} />
    </AdminStoryScope>
  ),
};

export const Empty: Story = {
  render: () => (
    <AdminStoryScope>
      <AdminStoragePane
        showCapacity
        storage={{
          usedBytes: 0,
          fileCount: 0,
          diskFreeBytes: 50 * 1024 ** 3,
          kinds: MOCK_ADMIN_STORAGE.kinds.map((row) => ({ ...row, fileCount: 0, bytes: 0 })),
        }}
      />
    </AdminStoryScope>
  ),
};
