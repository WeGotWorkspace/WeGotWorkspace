/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createMailAppBootstrap } from "@/lib/api/mock/mail-bootstrap";
import { createMockMailOperations } from "@/lib/api/mock/mail-mock-operations";
import { MAIL_SEED_NOW } from "@/lib/api/mock/mail-seed";
import {
  createMailSignaturesStore,
  createMemoryMailSignatures,
  type StoredMailSignature,
} from "@/lib/mail/mail-signatures";
import type { MailAPIOperations, MailSendInput } from "@/lib/models/mail-types";
import { loadMailComposeForm } from "@/mail-core/src/mail-compose-form-loader";
import { MailWorkspace } from "@/mail-core/src/mail-workspace";

const toast = vi.hoisted(() => ({
  show: vi.fn((_title: string, _options?: unknown) => "toast" as string | number),
  showError: vi.fn((_title: string, _options?: unknown) => "toast" as string | number),
}));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({
    show: toast.show,
    showError: toast.showError,
    showSuccess: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const SUBJECT = "Q1 planning: agenda and pre-reads";

/** The workspace on /mail with the planning conversation open; the rail reads the router. */
async function renderMail(operations: Partial<MailAPIOperations> = {}) {
  const bootstrap = createMailAppBootstrap();
  const ops = { ...createMockMailOperations(), ...operations };
  const rootRoute = createRootRoute({
    component: () => (
      <MailWorkspace
        {...bootstrap}
        operations={ops}
        now={new Date(MAIL_SEED_NOW)}
        initialThreadId="t-planning"
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/mail"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);
  await screen.findByRole("article", { name: SUBJECT });
  return ops;
}

/** The compose window, once open. */
async function composer() {
  return within(await screen.findByRole("dialog"));
}

/** Reply, Reply all or Forward under the conversation (each message has its own too). */
function answer(name: "Reply" | "Reply all" | "Forward") {
  const buttons = within(screen.getByRole("article", { name: SUBJECT })).getAllByRole("button", {
    name,
  });
  fireEvent.click(buttons[buttons.length - 1]);
}

beforeAll(async () => {
  // The app fetches the compose form once the list is idle; here it is ready from the start.
  await loadMailComposeForm();
  // Radix positions menus with these; jsdom has none of them.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  // A wide window: the list and the conversation side by side.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

/** Opens the menu beside Send and picks Save as draft. */
async function saveFromMenu(dialog: ReturnType<typeof within>) {
  fireEvent.keyDown(dialog.getByRole("button", { name: "More send options" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Save as draft" }));
}

afterEach(() => {
  cleanup();
  toast.show.mockClear();
  toast.showError.mockClear();
});

describe("Mail: answers open in the compose window", () => {
  it("Reply opens the window with the sender, the Re: subject, the quote and the cursor in the text", async () => {
    await renderMail();
    answer("Reply");
    const dialog = await composer();
    expect(dialog.getByRole("heading", { name: "Reply" })).toBeTruthy();
    expect(dialog.getByText("Priya Nair")).toBeTruthy();
    expect(dialog.getByRole("textbox", { name: "Subject" })).toHaveProperty(
      "value",
      `Re: ${SUBJECT}`,
    );
    const body = dialog.getByRole("textbox", { name: "Message" });
    expect(body.textContent).toContain("Priya Nair wrote:");
    expect(body.textContent).toContain("Good call, added it.");
    await waitFor(() => expect(body.contains(document.activeElement)).toBe(true));
    // No reply box under the conversation any more.
    expect(document.querySelector(".mail-inline-reply")).toBeNull();
  });

  it("Reply all adds the other recipients, minus me", async () => {
    await renderMail();
    answer("Reply all");
    const dialog = await composer();
    expect(dialog.getByRole("textbox", { name: "Subject" })).toHaveProperty(
      "value",
      `Re: ${SUBJECT}`,
    );
    expect(dialog.getByText("Priya Nair")).toBeTruthy();
    expect(dialog.queryByText("Alex Morgan")).toBeNull();
    const body = dialog.getByRole("textbox", { name: "Message" });
    await waitFor(() => expect(body.contains(document.activeElement)).toBe(true));
  });

  it("Forward keeps the attachments, starts with no recipients and focuses To", async () => {
    await renderMail();
    answer("Forward");
    const dialog = await composer();
    expect(dialog.getByRole("heading", { name: "Forward" })).toBeTruthy();
    expect(dialog.getByRole("textbox", { name: "Subject" })).toHaveProperty(
      "value",
      `Fwd: ${SUBJECT}`,
    );
    expect(dialog.getByText("Q1-planning-pre-read.pdf")).toBeTruthy();
    expect(dialog.queryAllByRole("button", { name: /^Remove Priya/ })).toHaveLength(0);
    // The recipients field takes focus after the dialog's own focus trap; on a busy machine
    // that can take longer than waitFor's default second.
    await waitFor(
      () => expect(document.activeElement).toBe(dialog.getByRole("combobox", { name: "To" })),
      { timeout: 3_000 },
    );
  });

  it("a reply carries its conversation when it is sent", async () => {
    const holdMessage = vi.fn((_input: MailSendInput) => ({
      release: async () => {},
      cancel: async () => {},
    }));
    await renderMail({ holdMessage });
    answer("Reply");
    const dialog = await composer();
    fireEvent.click(dialog.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(holdMessage).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "t-planning", subject: `Re: ${SUBJECT}` }),
    );
  });
});

describe("Mail: Save as draft", () => {
  it("from the Send menu: stores the draft, closes the window and says Saved to Drafts", async () => {
    const saveDraft = vi.fn(async (_input: MailSendInput) => {});
    await renderMail({ saveDraft });
    answer("Reply");
    const dialog = await composer();
    await saveFromMenu(dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({ subject: `Re: ${SUBJECT}`, threadId: "t-planning" }),
    );
    expect(saveDraft.mock.calls[0][0].draftId).toBeTruthy();
    expect(toast.show).toHaveBeenCalledWith("Saved to Drafts");
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it("Cmd+S and Ctrl+S save and close, without the browser's save dialog", async () => {
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      const saveDraft = vi.fn(async (_input: MailSendInput) => {});
      await renderMail({ saveDraft });
      answer("Reply");
      const dialog = await composer();
      const body = dialog.getByRole("textbox", { name: "Message" });
      let prevented = false;
      act(() => {
        prevented = !fireEvent.keyDown(body, { key: "s", ...modifier });
      });
      expect(prevented).toBe(true);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(saveDraft).toHaveBeenCalledTimes(1);
      expect(toast.show).toHaveBeenCalledWith("Saved to Drafts");
      cleanup();
      toast.show.mockClear();
    }
  });

  it("flushes the pending autosave: what was typed a moment ago is stored once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const saveDraft = vi.fn(async (_input: MailSendInput) => {});
      await renderMail({ saveDraft });
      answer("Reply");
      const dialog = await composer();
      const subject = dialog.getByRole("textbox", { name: "Subject" });
      fireEvent.change(subject, { target: { value: "Re: agenda, changed" } });
      // The autosave waits a moment after the last change; Save as draft does not.
      fireEvent.keyDown(subject, { key: "s", metaKey: true });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(saveDraft).toHaveBeenCalledTimes(1);
      expect(saveDraft.mock.calls[0][0].subject).toBe("Re: agenda, changed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes at once; a refused save opens the window again with what was written and says so", async () => {
    let refuse: (error: Error) => void = () => {};
    const saveDraft = vi.fn(
      (_input: MailSendInput) =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    );
    await renderMail({ saveDraft });
    answer("Reply");
    const dialog = await composer();
    fireEvent.keyDown(dialog.getByRole("textbox", { name: "Subject" }), {
      key: "s",
      ctrlKey: true,
    });
    // Closed while the server still stores it.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => refuse(new Error("offline")));
    const reopened = await composer();
    expect(await reopened.findByText(/This draft could not be saved/)).toBeTruthy();
    expect(reopened.getByRole("textbox", { name: "Subject" })).toHaveProperty(
      "value",
      `Re: ${SUBJECT}`,
    );
    expect(toast.show).not.toHaveBeenCalledWith("Saved to Drafts");
  });

  it("a new message saves from the menu too", async () => {
    const saveDraft = vi.fn(async (_input: MailSendInput) => {});
    await renderMail({ saveDraft });
    fireEvent.click(screen.getByRole("button", { name: "New email" }));
    const dialog = await composer();
    fireEvent.change(dialog.getByRole("textbox", { name: "Subject" }), {
      target: { value: "Plan" },
    });
    await saveFromMenu(dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saveDraft).toHaveBeenCalledWith(expect.objectContaining({ subject: "Plan" }));
  });
});

describe("Mail: signatures in compose", () => {
  it("starts with the mailbox's first signature and the picker swaps it in the text", async () => {
    // Your signatures live in your account: Mail reads them from the shared store.
    const signatures = createMemoryMailSignatures([
      { id: "full", name: "Full", text: "Alex Morgan\nNorthwind", accountIds: ["me"] },
      { id: "short", name: "Short", text: "Alex", accountIds: ["me", "support"] },
      { id: "team", name: "Team only", text: "Support desk", accountIds: ["support"] },
    ]);
    await renderMail({ signatures });
    await waitFor(() => expect(signatures.getSnapshot().loaded).toBe(true));
    answer("Reply");
    const dialog = await composer();
    const body = dialog.getByRole("textbox", { name: "Message" });
    await waitFor(() => expect(body.textContent).toContain("Northwind"));

    const picker = dialog.getByRole("combobox", { name: "Signature" });
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(screen.queryByRole("option", { name: "Team only" })).toBeNull();
    fireEvent.click(await screen.findByRole("option", { name: "Short" }));
    await waitFor(() => expect(body.textContent).not.toContain("Northwind"));
    expect(body.textContent).toContain("Alex");
    expect(body.textContent).toContain("Priya Nair wrote:");

    fireEvent.keyDown(dialog.getByRole("combobox", { name: "Signature" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "No signature" }));
    await waitFor(() => expect(body.textContent).not.toMatch(/--/));
  });

  it("adds the first signature to a draft opened before the list arrived", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const signatures = createMailSignaturesStore({
      read: async () => {
        await gate;
        return {
          signatures: [
            { id: "full", name: "Full", text: "Northwind desk", accountIds: ["me"], sortOrder: 0 },
          ],
          state: "1",
        };
      },
      write: async () => ({ created: {}, notFound: [], refused: {} }),
    });
    await renderMail({ signatures });
    answer("Reply");
    const dialog = await composer();
    const body = dialog.getByRole("textbox", { name: "Message" });
    expect(body.textContent).not.toContain("Northwind");
    release();
    await waitFor(() => expect(body.textContent).toContain("Northwind desk"));
    expect(body.textContent).toContain("Priya Nair wrote:");
  });

  it("adds a signature that arrives after the list was already read empty", async () => {
    let list: {
      id: string;
      name: string;
      text: string;
      accountIds: string[];
      sortOrder: number;
    }[] = [];
    const signatures = createMailSignaturesStore({
      read: async () => ({ signatures: list, state: String(list.length) }),
      write: async () => ({ created: {}, notFound: [], refused: {} }),
    });
    await renderMail({ signatures });
    await waitFor(() => expect(signatures.getSnapshot().loaded).toBe(true));
    answer("Reply");
    const dialog = await composer();
    const body = dialog.getByRole("textbox", { name: "Message" });
    expect(body.textContent).not.toContain("Northwind");
    list = [{ id: "full", name: "Full", text: "Northwind desk", accountIds: ["me"], sortOrder: 0 }];
    await signatures.refresh();
    await waitFor(() => expect(body.textContent).toContain("Northwind desk"));
  });
  it("follows a signature from its device id to the server id while a draft is open", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let rows: StoredMailSignature[] = [];
    const signatures = createMailSignaturesStore({
      read: async () => ({ signatures: rows, state: String(rows.length) }),
      write: async (change) => {
        await gate;
        rows = Object.values(change.create).map((fields) => ({ ...fields, id: "srv-1" }));
        return {
          created: Object.fromEntries(Object.keys(change.create).map((id) => [id, "srv-1"])),
          notFound: [],
          refused: {},
        };
      },
    });
    await renderMail({ signatures });
    await waitFor(() => expect(signatures.getSnapshot().loaded).toBe(true));
    void signatures.save([
      { id: "device-1", name: "Full", text: "Northwind desk", accountIds: ["me"] },
    ]);
    answer("Reply");
    const dialog = await composer();
    const body = dialog.getByRole("textbox", { name: "Message" });
    await waitFor(() => expect(body.textContent).toContain("Northwind desk"));
    release();
    await waitFor(() => expect(signatures.getSnapshot().signatures[0]?.id).toBe("srv-1"));
    await waitFor(() =>
      expect(dialog.getByRole("combobox", { name: "Signature" }).textContent).toContain("Full"),
    );
    fireEvent.keyDown(dialog.getByRole("combobox", { name: "Signature" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "No signature" }));
    await waitFor(() => expect(body.textContent).not.toContain("Northwind desk"));
  });
});
