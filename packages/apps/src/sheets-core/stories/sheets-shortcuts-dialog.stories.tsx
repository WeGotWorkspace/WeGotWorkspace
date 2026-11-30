import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Button } from "@/button/src/button";
import { SheetsShortcutsDialog } from "@/sheets-core/src/sheets-shortcuts-dialog";
import { sheetsShortcutGroups } from "@/sheets-core/src/sheets-shortcuts";
import { SheetsStoryScope } from "./sheets-story-scope";

function SheetsShortcutsDialogHarness({ mac = true }: { mac?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <SheetsStoryScope className="p-6">
      <Button variant="outline" onClick={() => setOpen(true)} label="Keyboard shortcuts" />
      <SheetsShortcutsDialog
        open={open}
        onOpenChange={setOpen}
        groups={sheetsShortcutGroups(mac)}
      />
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Panes/Shortcuts dialog",
  component: SheetsShortcutsDialogHarness,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SheetsShortcutsDialogHarness>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Mac spelling: ⌘ ⇧ ⌥. */
export const Mac: Story = {
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "Keyboard shortcuts",
    });
    await expect(within(dialog).getAllByText("⌘D").length).toBeGreaterThan(0);
  },
};

/** Windows and Linux spelling: Ctrl+ Shift+ Alt+. */
export const WindowsLinux: Story = {
  args: { mac: false },
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "Keyboard shortcuts",
    });
    await expect(within(dialog).getByText("Ctrl+Shift+V")).toBeInTheDocument();
  },
};
