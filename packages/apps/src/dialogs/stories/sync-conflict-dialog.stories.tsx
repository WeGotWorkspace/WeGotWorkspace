import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent } from "storybook/test";
import {
  SyncConflictDialog,
  type SyncConflictDialogLabels,
  type SyncConflictFieldRow,
} from "@/dialogs/src/sync-conflict-dialog";

const labels: SyncConflictDialogLabels = {
  conflictTitle: "Sync conflict",
  conflictDescription: (name) => `“${name}” changed here and on the server.`,
  conflictDescriptionFieldMerge: (name) => `Choose per field which version of “${name}” to keep.`,
  conflictRemaining: (count) => `${count} more to resolve`,
  conflictKeepMine: "Keep mine",
  conflictUseServer: "Use server",
  conflictFieldLocal: "Mine",
  conflictFieldServer: "Server",
  conflictApplyMerge: "Apply",
};

type Field = "phone" | "email";

const rows: SyncConflictFieldRow<Field>[] = [
  { key: "phone", label: "Phone", localValue: "06 1234 5678", serverValue: "06 8765 4321" },
  { key: "email", label: "Email", localValue: "anna@example.org", serverValue: "a@example.org" },
];

const meta = {
  title: "Components/Dialogs/Sync conflict",
  component: SyncConflictDialog<Field>,
  args: {
    open: true,
    itemName: "Anna de Vries",
    labels,
    onKeepLocal: fn(),
    onUseServer: fn(),
    onConfirmMerge: fn(),
  },
} satisfies Meta<typeof SyncConflictDialog<Field>>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Whole record: keep mine or use the server's. */
export const Binary: Story = {
  tags: ["vitest-ci"],
  args: { remainingCount: 2 },
  play: async ({ args }) => {
    await expect(await screen.findByText("2 more to resolve")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await expect(args.onKeepLocal).toHaveBeenCalled();
  },
};

/** Per field: every field starts on mine; picking the server's phone merges that in. */
export const FieldMerge: Story = {
  tags: ["vitest-ci"],
  args: { fieldRows: rows },
  play: async ({ args }) => {
    const phone = await screen.findByRole("radiogroup", { name: "Phone conflict resolution" });
    const serverPhone = phone.querySelector<HTMLElement>('[value="server"]');
    if (!serverPhone) throw new Error("server option missing");
    await userEvent.click(serverPhone);
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await expect(args.onConfirmMerge).toHaveBeenCalledWith({ phone: "server", email: "local" });
  },
};
