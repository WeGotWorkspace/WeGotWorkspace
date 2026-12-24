import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ActionBar } from "@/action-bar/src/action-bar";
import { TooltipProvider } from "@/ui/tooltip";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { useTextEditor } from "@/text-editor-core/src/use-text-editor";
import { NotesExportMenu } from "@/notes-core/src/notes-export-menu";

import "@/notes-core/src/notes-workspace.css";
import "@/text-editor-core/src/text-editor.css";

const meta: Meta = {
  title: "Features/Notes/Export Menu",
  decorators: [
    (Story) => (
      <TooltipProvider delayDuration={150}>
        <div className="notes-workspace notes-story-scope notes-story-scope--detail">
          <Story />
        </div>
      </TooltipProvider>
    ),
  ],
};

export default meta;
type Story = StoryObj;

function ExportMenuDemo() {
  const editor = useTextEditor({
    format: "markdown",
    content: "# Quote\n\nA note with **bold** text.",
    editable: true,
    autofocus: false,
  });
  return (
    <div className="flex min-h-[20rem] flex-col">
      <ActionBar
        rightLeading={
          <NotesExportMenu editor={editor} title="Quote" tags={["ideas"]} label="Export" />
        }
      />
      <TextEditorSheet editor={editor} variant="sheet" />
    </div>
  );
}

/** Print and Markdown download for a note: no Invite (Notes shares per notebook), no Word. */
export const ExportMenu: Story = {
  render: () => <ExportMenuDemo />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = await canvas.findByRole("button", { name: "Export" });
    await waitFor(() => expect((trigger as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(trigger);
    const menu = within(await within(document.body).findByRole("menu"));
    await expect(menu.getByRole("menuitem", { name: /Download Markdown/ })).toBeInTheDocument();
    await expect(menu.getByRole("menuitem", { name: "Print" })).toBeInTheDocument();
    await expect(menu.queryByRole("menuitem", { name: /Invite/ })).toBeNull();
    await expect(menu.queryByRole("menuitem", { name: /Word/ })).toBeNull();
  },
};
