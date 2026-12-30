import type { Meta, StoryObj } from "@storybook/react-vite";
import { Bold, Italic, Underline } from "lucide-react";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { IconButton } from "@/button/src/icon-button";
import { TruncatedLabel } from "@/ui/truncated-label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/**
 * Tooltips mount on the first hover or focus of their trigger; before that only the bare
 * trigger is rendered. The stories open them the way a person does: pointer and keyboard.
 */
const meta = {
  title: "UI/Primitives/Tooltip",
  component: Tooltip,
  tags: ["autodocs", "vitest-ci"],
  parameters: { layout: "centered" },
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

function Toolbar() {
  return (
    <div style={{ display: "flex", gap: 8, padding: 48 }}>
      <IconButton label="Bold" icon={<Bold />} />
      <IconButton label="Italic" icon={<Italic />} />
      <IconButton label="Underline" icon={<Underline />} />
    </div>
  );
}

function tooltipText() {
  return document.body.querySelector("[role='tooltip']")?.textContent;
}

/** Closed: only the buttons, no tooltip parts mounted yet. */
export const AtRest: Story = {
  render: () => <Toolbar />,
  play: async ({ canvasElement }) => {
    const bold = within(canvasElement).getByRole("button", { name: "Bold" });
    await expect(bold).toHaveAttribute("data-state", "closed");
    await expect(document.body.querySelector("[role='tooltip']")).toBeNull();
  },
};

/** Pointer: opens after the provider delay, above the same button element. */
export const Hover: Story = {
  render: () => <Toolbar />,
  play: async ({ canvasElement }) => {
    const bold = within(canvasElement).getByRole("button", { name: "Bold" });
    await userEvent.hover(bold);
    await waitFor(() => expect(tooltipText()).toBe("Bold"));
    await expect(within(canvasElement).getByRole("button", { name: "Bold" })).toBe(bold);
  },
};

/** Keyboard: Tab onto a button shows its tooltip at once, and the focus stays on it. */
export const KeyboardFocus: Story = {
  render: () => <Toolbar />,
  play: async ({ canvasElement }) => {
    const italic = within(canvasElement).getByRole("button", { name: "Italic" });
    await userEvent.tab();
    await userEvent.tab();
    await expect(italic).toHaveFocus();
    await waitFor(() => expect(tooltipText()).toBe("Italic"));
    await expect(italic).toHaveAttribute("aria-describedby");
  },
};

/** Plain trigger without `asChild`, as some callers use it. */
export const PlainTrigger: Story = {
  render: () => (
    <div style={{ padding: 48 }}>
      <Tooltip>
        <TooltipTrigger>Help</TooltipTrigger>
        <TooltipContent side="bottom">Opens the help pages</TooltipContent>
      </Tooltip>
    </div>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.hover(within(canvasElement).getByRole("button", { name: "Help" }));
    await waitFor(() => expect(tooltipText()).toBe("Opens the help pages"));
  },
};

/** A cut-off sidebar label shows its full text; a label that fits shows nothing. */
export const TruncatedLabels: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 8, width: 160, padding: 48 }}>
      <TruncatedLabel className="block truncate">
        Quarterly planning and budget review
      </TruncatedLabel>
      <TruncatedLabel className="block truncate">Inbox</TruncatedLabel>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.hover(canvas.getByText("Inbox"));
    await new Promise((resolve) => setTimeout(resolve, 700));
    await expect(document.body.querySelector("[role='tooltip']")).toBeNull();
    await userEvent.hover(canvas.getByText("Quarterly planning and budget review"));
    await waitFor(() => expect(tooltipText()).toBe("Quarterly planning and budget review"), {
      timeout: 2000,
    });
  },
};
