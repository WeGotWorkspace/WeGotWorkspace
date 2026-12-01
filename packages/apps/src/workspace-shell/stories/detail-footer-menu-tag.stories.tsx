import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { DetailFooterMenuTag } from "@/workspace-shell/src/detail-footer-menu-tag";
import { WorkspaceDetailFooter } from "@/workspace-shell/src/workspace-detail-footer";

/**
 * Mock-tier coverage for DetailFooterMenuTag: the footer chip that opens a menu of counts
 * (Docs: words or characters; Sheets: rows or columns).
 */
const meta = {
  title: "UI/Patterns/Detail Footer Menu Tag",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj;

const OPTIONS = ["4 rows", "6 columns"] as const;

function Harness() {
  const [chosen, setChosen] = useState<(typeof OPTIONS)[number]>(OPTIONS[0]);
  return (
    <WorkspaceDetailFooter
      tags={
        <DetailFooterMenuTag
          label={chosen}
          ariaLabel={`${chosen}, choose what to count`}
          items={OPTIONS.map((option) => ({
            id: option,
            label: option,
            checked: chosen === option,
            onClick: () => setChosen(option),
          }))}
        />
      }
    />
  );
}

export const Default: Story = {
  tags: ["vitest-ci"],
  render: () => <Harness />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("button", { name: "4 rows, choose what to count" }),
    ).toBeVisible();
  },
};
