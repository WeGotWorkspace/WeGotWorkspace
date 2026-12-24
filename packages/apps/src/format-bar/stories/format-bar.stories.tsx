import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  PaintBucket,
  Underline,
} from "lucide-react";
import { expect, userEvent, within } from "storybook/test";
import { FormatBar, FormatBarIconButton, FormatBarSeparator } from "@/format-bar/src/format-bar";
import { FormatBarHistory } from "@/format-bar/src/format-bar-history";
import { FormatBarMenuButton } from "@/format-bar/src/format-bar-menu-button";
import { FormatBarAlignMenu, type FormatBarAlign } from "@/format-bar/src/format-bar-align-menu";
import { FormatBarTooltip } from "@/format-bar/src/format-bar-tooltip";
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
          <FormatBarSeparator />
          {/* A dropdown trigger (Sheets' fill colour): icon, chevron and a tooltip. */}
          <FormatBarMenuButton size={size} label="Fill colour" icon={<PaintBucket aria-hidden />} />
          <FormatBarTooltip label="Wrap text (comes later)" disabled>
            <button type="button" disabled className="format-bar__disabled-demo">
              Wrap
            </button>
          </FormatBarTooltip>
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
    await expect(canvas.getByRole("button", { name: "Fill colour" })).toBeInTheDocument();
  },
};

/** Medium controls for tighter chrome. */
export const Medium: Story = { args: { size: "md" } };

function AlignMenuHarness({ auto }: { auto: boolean }) {
  const [value, setValue] = useState<FormatBarAlign | undefined>(auto ? undefined : "center");
  return (
    <TooltipProvider>
      <div className="flex justify-center p-8">
        <FormatBar label="Formatting" size="lg">
          <FormatBarAlignMenu
            size="lg"
            value={value}
            onChange={setValue}
            auto={auto}
            justify={!auto}
            labels={{
              menu: "Alignment",
              auto: "Automatic",
              left: "Left",
              center: "Center",
              right: "Right",
              justify: "Justify",
            }}
          />
        </FormatBar>
      </div>
    </TooltipProvider>
  );
}

/** Alignment as a dropdown: the trigger shows what is in force; Docs paragraphs, with Justify. */
export const AlignMenu: Story = {
  render: () => <AlignMenuHarness auto={false} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Alignment" })).toBeInTheDocument();
  },
};

/** The Sheets flavour: an Automatic row that clears the choice, no Justify. */
export const AlignMenuAutomatic: Story = {
  render: () => <AlignMenuHarness auto />,
};

function HistoryHarness() {
  const [steps, setSteps] = useState(1);
  const [undone, setUndone] = useState(0);
  return (
    <TooltipProvider>
      <div className="flex justify-center p-8">
        <FormatBar label="Formatting">
          <FormatBarHistory
            size="lg"
            canUndo={steps > 0}
            canRedo={undone > 0}
            onUndo={() => {
              setSteps(steps - 1);
              setUndone(undone + 1);
            }}
            onRedo={() => {
              setSteps(steps + 1);
              setUndone(undone - 1);
            }}
          />
        </FormatBar>
      </div>
    </TooltipProvider>
  );
}

/** Undo and redo as in Docs and Sheets: each is disabled while its stack is empty. */
export const History: Story = {
  render: () => <HistoryHarness />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Redo" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Undo" }));
    await expect(canvas.getByRole("button", { name: "Undo" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Redo" })).toBeEnabled();
  },
};
