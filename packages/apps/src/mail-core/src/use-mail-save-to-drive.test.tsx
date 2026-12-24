import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  MailAccount,
  MailAPIOperations,
  MailDriveAccess,
  MailMessage,
} from "@/lib/models/mail-types";
import type { MailDriveFolderPickerProps } from "@/mail-core/src/mail-drive-folder-picker";
import { defaultMailLabels as L } from "@/mail-core/src/mail-labels";
import { MailMessageCard } from "@/mail-core/src/mail-message-card";
import { useMailSaveToDrive } from "@/mail-core/src/use-mail-save-to-drive";
import { TooltipProvider } from "@/ui/tooltip";

const toast = vi.hoisted(() => ({ showSuccess: vi.fn(), showError: vi.fn() }));
const connectivity = vi.hoisted(() => ({ online: true }));
const pickerProps = vi.hoisted(() => ({ last: null as MailDriveFolderPickerProps | null }));

vi.mock("@/hooks/use-app-toast", () => ({ useAppToast: () => toast }));
vi.mock("@/hooks/use-connectivity", () => ({ useConnectivity: () => connectivity }));
vi.mock("@/mail-core/src/mail-drive-folder-picker", () => ({
  MailDriveFolderPicker: (props: MailDriveFolderPickerProps) => {
    pickerProps.last = props;
    return <div role="dialog" aria-label="Picker" />;
  },
}));

const team: MailAccount = {
  id: "t",
  kind: "team",
  teamId: "studio",
  name: "Studio",
  address: "hi@studio.test",
  color: "green",
};

const message: MailMessage = {
  id: "m1",
  from: { name: "Bob", email: "bob@example.test" },
  to: [{ email: "hi@studio.test" }],
  cc: [],
  date: "2026-12-24T08:00:00Z",
  body: ["See attached."],
  attachments: [
    { id: "t:mb-1", name: "Invoice.pdf", sizeBytes: 1000, contentType: "application/pdf" },
    { id: "t:mb-2", name: "Photo.jpg", sizeBytes: 2000, contentType: "image/jpeg" },
  ],
  unread: false,
};

function Harness({
  operations,
  drive,
  onDownload,
}: {
  operations: MailAPIOperations;
  drive?: MailDriveAccess;
  onDownload: (id: string) => void;
}) {
  const { attachmentMenuFor, picker } = useMailSaveToDrive({
    L,
    accounts: [team],
    operations,
    drive,
    username: "ann",
  });
  return (
    <TooltipProvider>
      <MailMessageCard
        message={message}
        L={L}
        myEmails={new Set()}
        expanded
        onToggle={vi.fn()}
        onReply={vi.fn()}
        onReplyAll={vi.fn()}
        onForward={vi.fn()}
        onDownload={onDownload}
        attachmentMenu={attachmentMenuFor?.("t")}
      />
      {picker}
    </TooltipProvider>
  );
}

function openMenu(name: string) {
  const trigger = screen.getByRole("button", { name });
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
}

function setup(drive?: Partial<MailDriveAccess>) {
  const saveAttachmentToDrive = vi.fn(async ({ attachmentId }: { attachmentId: string }) => ({
    fileNodeId: `fn-${attachmentId}`,
    name: attachmentId === "t:mb-1" ? "Invoice.pdf" : "Photo.jpg",
    parentId: "fn-folder",
  }));
  const onDownload = vi.fn();
  const access: MailDriveAccess | undefined = drive
    ? {
        loadOperations: vi.fn(async () => ({}) as never),
        folderId: vi.fn(async () => "fn-picked"),
        openFile: vi.fn(async () => {}),
        ...drive,
      }
    : undefined;
  render(<Harness operations={{ saveAttachmentToDrive }} drive={access} onDownload={onDownload} />);
  return { saveAttachmentToDrive, onDownload, access };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  connectivity.online = true;
  pickerProps.last = null;
});

describe("Save to Drive on a message's files", () => {
  it("keeps Download as the chip's main action", () => {
    const { onDownload, saveAttachmentToDrive } = setup({});
    fireEvent.click(screen.getByRole("button", { name: /^Download ?Invoice\.pdf/ }));
    expect(onDownload).toHaveBeenCalledWith("t:mb-1");
    expect(saveAttachmentToDrive).not.toHaveBeenCalled();
  });

  it("saves into the default folder and offers Open in Drive", async () => {
    const { saveAttachmentToDrive, access } = setup({});
    openMenu(L.attachmentMore("Invoice.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: L.saveToDrive }));

    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalled());
    expect(saveAttachmentToDrive).toHaveBeenCalledWith({ attachmentId: "t:mb-1", folderId: null });
    const [title, options] = toast.showSuccess.mock.calls[0] ?? [];
    expect(title).toBe("Saved to Drive: Invoice.pdf");
    expect(options).toMatchObject({ canRetry: true, retryLabel: "Open in Drive" });
    options.onRetry();
    expect(access?.openFile).toHaveBeenCalledWith("fn-t:mb-1");
  });

  it("saves every file from the all-attachments menu", async () => {
    const { saveAttachmentToDrive } = setup({});
    openMenu(L.attachmentsMore);
    fireEvent.click(screen.getByRole("menuitem", { name: L.saveAllToDrive }));
    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalled());
    expect(saveAttachmentToDrive.mock.calls.map(([input]) => input.attachmentId)).toEqual([
      "t:mb-1",
      "t:mb-2",
    ]);
    expect(toast.showSuccess.mock.calls[0]?.[0]).toBe("Saved 2 files to Drive");
  });

  it("says Drive is full when the server answers overQuota", async () => {
    const { saveAttachmentToDrive } = setup({});
    const { MailError } = await import("@/lib/offline/mail/mail-error");
    saveAttachmentToDrive.mockRejectedValueOnce(new MailError("overQuota"));
    openMenu(L.attachmentMore("Invoice.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: L.saveToDrive }));
    await waitFor(() => expect(toast.showError).toHaveBeenCalledWith("Drive is full"));
    expect(toast.showSuccess).not.toHaveBeenCalled();
  });

  it("reports the files already saved when a later one fails", async () => {
    const { saveAttachmentToDrive } = setup({});
    const { MailError } = await import("@/lib/offline/mail/mail-error");
    saveAttachmentToDrive.mockResolvedValueOnce({
      fileNodeId: "fn-t:mb-1",
      name: "Invoice.pdf",
      parentId: "fn-folder",
    });
    saveAttachmentToDrive.mockRejectedValueOnce(new MailError("overQuota"));
    openMenu(L.attachmentsMore);
    fireEvent.click(screen.getByRole("menuitem", { name: L.saveAllToDrive }));
    await waitFor(() => expect(toast.showError).toHaveBeenCalledWith("Drive is full"));
    expect(toast.showSuccess.mock.calls[0]?.[0]).toBe("Saved to Drive: Invoice.pdf");
  });

  it("opens Drive's picker on the Team's Drive and saves into the picked folder", async () => {
    const { saveAttachmentToDrive, access } = setup({});
    openMenu(L.attachmentMore("Invoice.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: L.saveToDrivePick }));

    await screen.findByRole("dialog", { name: "Picker" });
    expect(access?.loadOperations).toHaveBeenCalled();
    expect(pickerProps.last?.account).toBe(team);
    expect(pickerProps.last?.root).toEqual({ apiPath: "/groups/studio", name: "Studio" });

    await act(async () => pickerProps.last?.onConfirm("/groups/studio/Invoices"));
    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalled());
    expect(access?.folderId).toHaveBeenCalledWith("/groups/studio/Invoices");
    expect(saveAttachmentToDrive).toHaveBeenCalledWith({
      attachmentId: "t:mb-1",
      folderId: "fn-picked",
    });
    expect(screen.queryByRole("dialog", { name: "Picker" })).toBeNull();
  });

  it("refuses a picked folder outside the mailbox owner's Drive", async () => {
    const { saveAttachmentToDrive, access } = setup({});
    openMenu(L.attachmentMore("Invoice.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: L.saveToDrivePick }));
    await screen.findByRole("dialog", { name: "Picker" });

    await act(async () => pickerProps.last?.onConfirm("/users/ann/Documents"));
    expect(toast.showError).toHaveBeenCalledWith("This mailbox saves only into Studio");
    expect(access?.folderId).not.toHaveBeenCalled();
    expect(saveAttachmentToDrive).not.toHaveBeenCalled();
  });

  it("offers only the default folder without Drive access for the picker", () => {
    setup();
    openMenu(L.attachmentMore("Invoice.pdf"));
    expect(screen.getByRole("menuitem", { name: L.saveToDrive })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: L.saveToDrivePick })).toBeNull();
  });

  it("turns the Drive items off with a hint while offline", () => {
    connectivity.online = false;
    const { saveAttachmentToDrive } = setup({});
    openMenu(L.attachmentMore("Invoice.pdf"));
    const item = screen.getByRole("menuitem", { name: new RegExp(`^${L.saveToDrive}(?!…)`) });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain(L.saveToDriveNeedsConnection);
    fireEvent.click(item);
    expect(saveAttachmentToDrive).not.toHaveBeenCalled();
  });
});
