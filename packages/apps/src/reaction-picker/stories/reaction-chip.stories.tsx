import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ReactionNamesProvider } from "@/reaction-picker/src/reaction-names";
import { ReactionAddPicker, ReactionChip } from "@/reaction-picker/src/reaction-chip";

const PEOPLE = [
  { id: "ada", displayName: "Ada Lovelace" },
  { id: "alan", displayName: "Alan Turing" },
  { id: "me", displayName: "Wouter" },
];

function ReactionChipDemo() {
  const [reactors, setReactors] = useState<Record<string, string[]>>({ "👍": ["ada", "alan"] });
  const toggle = (emoji: string) => {
    const current = reactors[emoji] ?? [];
    setReactors({
      ...reactors,
      [emoji]: current.includes("me") ? current.filter((id) => id !== "me") : [...current, "me"],
    });
  };
  return (
    <ReactionNamesProvider people={PEOPLE} selfId="me">
      <div className="flex items-center gap-1.5 p-16">
        {Object.entries(reactors)
          .filter(([, ids]) => ids.length > 0)
          .map(([emoji, ids]) => (
            <ReactionChip
              key={emoji}
              emoji={emoji}
              reactors={ids}
              reacted={ids.includes("me")}
              onClick={() => toggle(emoji)}
            />
          ))}
        <ReactionAddPicker
          label="Add reaction"
          isPicked={(e) => reactors[e]?.includes("me") ?? false}
          onPick={toggle}
        />
      </div>
    </ReactionNamesProvider>
  );
}

const meta = {
  title: "UI/Patterns/Reaction Chip",
  component: ReactionChipDemo,
} satisfies Meta<typeof ReactionChipDemo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The one reaction look for Meet, Tasks and Docs: capsule chips plus the smile add button. */
export const Default: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const chip = canvas.getByRole("button", { name: /2 Ada Lovelace, Alan Turing/ });
    await expect(chip.getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(chip);
    await waitFor(() => expect(chip.getAttribute("aria-pressed")).toBe("true"));
    await expect(chip.textContent).toContain("3");
    await expect(chip.getAttribute("aria-label")).toContain("Wouter (you)");
    await expect(canvas.getByRole("button", { name: "Add reaction" })).toBeTruthy();
  },
};
