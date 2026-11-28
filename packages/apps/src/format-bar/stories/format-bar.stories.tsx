import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  Underline,
  WrapText,
} from "lucide-react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { FormatBar, FormatBarIconButton, FormatBarSeparator } from "@/format-bar/src/format-bar";
import { FormatBarMenuButton } from "@/format-bar/src/format-bar-menu-button";
import { FormatBarTooltip } from "@/format-bar/src/format-bar-tooltip";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { TooltipProvider } from "@/ui/tooltip";

function FormatBarHarness({ size = "lg" }: { size?: "md" | "lg" }) {
  const [marks, setMarks] = useState<Record<string, boolean>>({ bold: true });
  const [align, setAlign] = useState("left");
  const toggle = (mark: string) => setMarks((current) => ({ ...current, [mark]: !current[mark] }));
  return (
    <TooltipProvider>
      <div className="flex justify-center p-8">
        <FormatBar label="Formatting" size={size}>
          <FormatBarIconButton
            size={size}
            toggle
            label="Bold"
            icon={<Bold aria-hidden />}
            active={marks.bold}
            onClick={() => toggle("bold")}
          />
          <FormatBarIconButton
            size={size}
            toggle
            label="Italic"
            icon={<Italic aria-hidden />}
            active={marks.italic}
            onClick={() => toggle("italic")}
          />
          <FormatBarIconButton
            size={size}
            toggle
            label="Underline"
            icon={<Underline aria-hidden />}
            active={marks.underline}
            onClick={() => toggle("underline")}
          />
          <FormatBarSeparator />
          <FormatBarIconButton
            size={size}
            toggle
            label="Align left"
            icon={<AlignLeft aria-hidden />}
            active={align === "left"}
            onClick={() => setAlign("left")}
          />
          <FormatBarIconButton
            size={size}
            toggle
            label="Align centre"
            icon={<AlignCenter aria-hidden />}
            active={align === "center"}
            onClick={() => setAlign("center")}
          />
          <FormatBarIconButton
            size={size}
            toggle
            label="Align right"
            icon={<AlignRight aria-hidden />}
            active={align === "right"}
            onClick={() => setAlign("right")}
            disabled
          />
        </FormatBar>
      </div>
    </TooltipProvider>
  );
}

const meta = {
  title: "UI/Patterns/Format Bar",
  component: FormatBar,
  render: (args) => <FormatBarHarness size={args.size === "md" ? "md" : "lg"} />,
  args: { label: "Formatting", size: "lg", children: null },
  argTypes: { size: { control: "inline-radio", options: ["md", "lg"] } },
} satisfies Meta<typeof FormatBar>;

export default meta;
type Story = StoryObj<typeof FormatBar>;

/** The Docs pill: frost chrome, `lg` outline icon buttons, hairline separators. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("toolbar", { name: "Formatting" })).toBeInTheDocument();
    const italic = canvas.getByRole("button", { name: "Italic" });
    await expect(italic).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(italic);
    await expect(italic).toHaveAttribute("aria-pressed", "true");
  },
};

/** Medium controls for tighter chrome. */
export const Medium: Story = { args: { size: "md" } };

function MenuButtonHarness() {
  const [align, setAlign] = useState<"left" | "center">("left");
  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex justify-center p-8">
        <FormatBar label="Formatting" size="lg">
          <DropdownMenu
            trigger={
              <FormatBarMenuButton
                size="lg"
                label="Alignment"
                icon={align === "left" ? <AlignLeft aria-hidden /> : <AlignCenter aria-hidden />}
                active={align === "center"}
              />
            }
            items={[
              {
                id: "left",
                label: "Left",
                checked: align === "left",
                onClick: () => setAlign("left"),
              },
              {
                id: "center",
                label: "Centre",
                checked: align === "center",
                onClick: () => setAlign("center"),
              },
            ]}
          />
          <FormatBarSeparator />
          {/* A disabled control still says what it is: FormatBarTooltip hovers through a wrapper. */}
          <FormatBarTooltip label="Wrap text (comes later)" disabled>
            <FormatBarIconButton
              size="lg"
              label="Wrap text"
              icon={<WrapText aria-hidden />}
              disabled
            />
          </FormatBarTooltip>
        </FormatBar>
      </div>
    </TooltipProvider>
  );
}

/** A menu trigger (FormatBarMenuButton: icon, chevron, tooltip) and a disabled control's tooltip. */
export const MenuButton: StoryObj<typeof MenuButtonHarness> = {
  render: () => <MenuButtonHarness />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "Alignment" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Centre" }));
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Alignment" })).toHaveClass(
        "format-bar-menu-button",
      ),
    );
    await userEvent.hover(canvasElement.querySelector(".format-bar__disabled-tip") as Element);
    await expect(await body.findByRole("tooltip")).toHaveTextContent("Wrap text (comes later)");
  },
};
