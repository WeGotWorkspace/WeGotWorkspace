import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { RenameFileDialog } from "@/dialogs/src/rename-file-dialog";
import { RenameFilenameField } from "@/dialogs/src/rename-filename-field";

function Harness({
  initialName = "Kwartaalplan",
  extension = ".md",
  onSubmit,
}: {
  initialName?: string;
  extension?: string;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initialName);
  return (
    <RenameFileDialog
      open
      title="Rename"
      description="Give the file a new name."
      placeholder="Name"
      cancelLabel="Cancel"
      confirmLabel="Rename"
      baseName={name}
      onBaseNameChange={setName}
      extension={extension}
      surfaceClassName="docs-dialog-surface"
      onClose={() => undefined}
      onSubmit={() => onSubmit(name)}
    />
  );
}

const meta = {
  title: "Components/Dialogs/Rename file",
  component: Harness,
  args: { onSubmit: fn() },
} satisfies Meta<typeof Harness>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The extension stays apart from the name; Enter renames. */
export const Default: Story = {
  tags: ["vitest-ci"],
  play: async ({ args }) => {
    const field = await screen.findByRole("textbox", { name: "Name" });
    await expect(field).toHaveValue("Kwartaalplan");
    await expect(screen.getByText(".md")).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.type(field, "Jaarplan{Enter}");
    await expect(args.onSubmit).toHaveBeenCalledWith("Jaarplan");
  },
};

/** An empty name cannot be submitted. */
export const EmptyName: Story = {
  tags: ["vitest-ci"],
  args: { initialName: "" },
  play: async () => {
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled());
  },
};

/** The field alone, without an extension: a plain input of the canonical size. */
export const FieldWithoutExtension: StoryObj = {
  tags: ["vitest-ci"],
  render: () => {
    function Field() {
      const [name, setName] = useState("Map");
      return <RenameFilenameField placeholder="Name" baseName={name} onBaseNameChange={setName} />;
    }
    return <Field />;
  },
  play: async () => {
    await expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Map");
  },
};
