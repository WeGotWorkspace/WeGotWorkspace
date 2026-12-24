import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMockCalendarReplyMailboxOperations,
  mockCalendarReplyMailbox,
} from "@/lib/api/mock/calendar-reply-mailbox";
import { MailboxLoginsLimitedError } from "@/lib/api/wgw/calendar-reply-mailbox";
import { incomingEmailLabels as labels } from "@/settings-core/src/settings-incoming-email-labels";
import { SettingsIncomingEmailPane } from "@/settings-core/src/settings-incoming-email-pane";
import { TooltipProvider } from "@/ui/tooltip";
import type { CalendarReplyMailbox } from "@wgw/openapi-types/calendars-types";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ showSuccess: toast.success, showError: toast.error }),
}));

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function spiedOperations(seed: CalendarReplyMailbox | null = null) {
  const operations = createMockCalendarReplyMailboxOperations(seed);
  vi.spyOn(operations, "save");
  vi.spyOn(operations, "test");
  vi.spyOn(operations, "disconnect");
  return operations;
}

function renderSection(operations = spiedOperations()) {
  render(
    <TooltipProvider>
      <SettingsIncomingEmailPane operations={operations} />
    </TooltipProvider>,
  );
  return operations;
}

/** The mailbox dialog's field named `label`. */
function dialogField(label: string): HTMLInputElement {
  return within(screen.getByRole("dialog")).getByLabelText(label) as HTMLInputElement;
}

function type(label: string, value: string): void {
  fireEvent.change(dialogField(label), { target: { value } });
}

/** The row's Connect or Edit button opens the dialog. */
async function openDialog(name: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog");
}

/** The dialog's own Save or Connect button. */
function submit(name: string): void {
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
}

/** An item of the row's ⋮ menu. */
async function chooseFromMenu(name: string): Promise<void> {
  fireEvent.pointerDown(await screen.findByRole("button", { name: labels.moreOptions }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name }));
}

/** The connection tag in the row (none while nothing is connected). */
function tag(): string {
  return screen.getByRole("status").textContent ?? "";
}

/** What the tag's tooltip says. */
function tagDetail(): string | null {
  return screen.getByRole("status").getAttribute("aria-description");
}

/** A connected mailbox; Check connection gets it back unchanged. */
function seeded(overrides: Parameters<typeof mockCalendarReplyMailbox>[0] = {}) {
  const seed = mockCalendarReplyMailbox(overrides);
  const operations = spiedOperations(seed);
  vi.mocked(operations.test).mockResolvedValue({ mailbox: seed });
  return operations;
}

function fillNewMailbox(password: string): void {
  type(labels.host, "imap.example.org");
  type(labels.username, "me@example.org");
  type(labels.password, password);
}

beforeEach(() => {
  setOnline(true);
  toast.success.mockClear();
  toast.error.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("SettingsIncomingEmailPane", () => {
  it("connects a mailbox in the dialog after the login succeeds, then shows it as one row", async () => {
    const operations = renderSection();
    expect(await screen.findByText(labels.noMailbox)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();

    await openDialog(labels.connect);
    fillNewMailbox("app-password");
    submit(labels.connect);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(operations.save).toHaveBeenCalledWith({
      host: "imap.example.org",
      security: "ssl",
      username: "me@example.org",
      password: "app-password",
      folder: "INBOX",
    });
    expect(toast.success).toHaveBeenCalledWith(labels.connected);
    expect(tag()).toBe(labels.tag.connected);
    expect(screen.getByText("imap.example.org")).toBeTruthy();
    expect(screen.getByRole("button", { name: labels.edit })).toBeTruthy();
    expect(screen.queryByRole("button", { name: labels.connect })).toBeNull();
  });

  it("shows Connecting while the first login runs", async () => {
    const operations = spiedOperations();
    let finish: () => void = () => {};
    vi.mocked(operations.save).mockImplementationOnce(
      (update) =>
        new Promise((resolve) => {
          finish = () => resolve({ mailbox: mockCalendarReplyMailbox({ host: update.host }) });
        }),
    );
    renderSection(operations);

    await openDialog(labels.connect);
    fillNewMailbox("app-password");
    submit(labels.connect);

    const pending = await within(screen.getByRole("dialog")).findByRole("button", {
      name: labels.connecting,
    });
    expect((pending as HTMLButtonElement).disabled).toBe(true);

    finish();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tag()).toBe(labels.tag.connected);
  });

  it("shows Connected when signing in works, even before any sender can be verified", async () => {
    const operations = spiedOperations();
    vi.mocked(operations.save).mockImplementation(async (update) => ({
      mailbox: mockCalendarReplyMailbox({ host: update.host, trustedServer: null }),
    }));
    renderSection(operations);

    await openDialog(labels.connect);
    fillNewMailbox("app-password");
    submit(labels.connect);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast.success).toHaveBeenCalledWith(labels.connected);
    expect(tag()).toBe(labels.tag.connected);
    expect(screen.queryByText(/calendar|invitation/i)).toBeNull();
  });

  it("keeps the dialog as typed and says why when the login fails", async () => {
    const operations = renderSection();

    await openDialog(labels.connect);
    fillNewMailbox("wrong");
    submit(labels.connect);

    expect((await screen.findByRole("alert")).textContent).toBe(labels.errors.auth_failed);
    expect(operations.save).toHaveBeenCalledTimes(1);
    expect(dialogField(labels.host).value).toBe("imap.example.org");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks for the password before the first connect", async () => {
    const operations = renderSection();

    await openDialog(labels.connect);
    type(labels.host, "imap.example.org");
    type(labels.username, "me@example.org");
    submit(labels.connect);

    expect((await screen.findByRole("alert")).textContent).toBe(labels.required);
    expect(operations.save).not.toHaveBeenCalled();
  });

  it("rejects a port that is not a number instead of sending it", async () => {
    const operations = renderSection();

    await openDialog(labels.connect);
    fillNewMailbox("app-password");
    type(labels.port, "99a");
    submit(labels.connect);

    expect((await screen.findByRole("alert")).textContent).toBe(labels.invalid);
    expect(operations.save).not.toHaveBeenCalled();
  });

  it("says when the mail server can be checked again after too many logins", async () => {
    const operations = seeded();
    vi.mocked(operations.test).mockRejectedValueOnce(
      new MailboxLoginsLimitedError("POST failed (429)", 120, "rate_limited"),
    );
    renderSection(operations);
    await chooseFromMenu(labels.check);

    const alert = (await screen.findByRole("alert")).textContent ?? "";
    expect(alert).toMatch(/^The mail server was tested several times in a row\. Test again after /);
    expect(operations.test).toHaveBeenCalledTimes(1);
  });

  it("checks a saved mailbox only when asked", async () => {
    const operations = renderSection(
      spiedOperations(mockCalendarReplyMailbox({ active: false, lastError: "auth_failed" })),
    );
    await screen.findByRole("button", { name: labels.edit });
    expect(tag()).toBe(labels.tag.paused);
    expect(operations.test).not.toHaveBeenCalled();

    await chooseFromMenu(labels.check);

    await waitFor(() => expect(tag()).toBe(labels.tag.connected));
    expect(operations.test).toHaveBeenCalledTimes(1);
    expect(operations.save).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(labels.checked);
  });

  it("saves edits from the dialog with a login, keeping the password and the folder", async () => {
    const operations = renderSection(seeded({ folder: "Calendar replies" }));

    await openDialog(labels.edit);
    expect(dialogField(labels.host).value).toBe("imap.example.com");
    expect(screen.getByText("Saved")).toBeTruthy();
    type(labels.username, "me+cal@example.com");
    expect(operations.save).not.toHaveBeenCalled();
    submit(labels.save);

    await waitFor(() =>
      expect(operations.save).toHaveBeenCalledWith({
        host: "imap.example.com",
        security: "ssl",
        username: "me+cal@example.com",
        folder: "Calendar replies",
      }),
    );
    expect(operations.save).toHaveBeenCalledTimes(1);
    expect(operations.test).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast.success).toHaveBeenCalledWith(labels.saved);
  });

  it("needs the password again for a new port, typed after Replace", async () => {
    const operations = renderSection(seeded());

    await openDialog(labels.edit);
    type(labels.port, "1993");
    submit(labels.save);

    expect((await screen.findByRole("alert")).textContent).toBe(labels.passwordAgain);
    expect(operations.save).not.toHaveBeenCalled();
    // The password field is open now; the stored one cannot go to another port.
    type(labels.password, "app-password");
    submit(labels.save);

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(labels.saved));
    expect(operations.save).toHaveBeenCalledWith(
      expect.objectContaining({ port: 1993, password: "app-password" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the dialog open with the reason when a new password fails", async () => {
    renderSection(seeded());
    const dialog = await openDialog(labels.edit);

    fireEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    type(labels.password, "wrong");
    submit(labels.save);

    expect(await within(dialog).findByText(labels.errors.auth_failed)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("asks before it disconnects a mailbox", async () => {
    const operations = renderSection(seeded());
    await chooseFromMenu(labels.disconnect);

    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain(labels.disconnectDescription);
    fireEvent.click(within(confirm).getByRole("button", { name: labels.cancel }));
    expect(operations.disconnect).not.toHaveBeenCalled();

    await chooseFromMenu(labels.disconnect);
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: labels.disconnect,
      }),
    );

    await screen.findByRole("button", { name: labels.connect });
    expect(operations.disconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByText(labels.noMailbox)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    [{ active: false, lastError: "auth_failed" as const }, labels.tag.paused, labels.statusPaused],
    [{ lastError: "connect_failed" as const }, labels.tag.failed, labels.errors.connect_failed],
    [
      { lastError: "dns_unavailable" as const },
      labels.tag.connected,
      labels.errors.dns_unavailable,
    ],
  ])("shows how reading goes (%o)", async (overrides, tagLabel, detail) => {
    renderSection(seeded(overrides));
    await screen.findByRole("button", { name: labels.edit });
    expect(tag()).toBe(tagLabel);
    expect(tagDetail()).toContain(detail);
  });

  it("shows a mailbox without a trusted receiving server as Connected, with no error", async () => {
    renderSection(seeded({ trustedServer: null, lastError: "untrusted_server_unknown" as const }));
    await screen.findByRole("button", { name: labels.edit });
    expect(tag()).toBe(labels.tag.connected);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains what is read and the Gmail app password step behind the info button", async () => {
    renderSection();
    await screen.findByText(labels.noMailbox);
    expect(screen.getByRole("button", { name: labels.about })).toBeTruthy();
    expect(screen.queryByText(labels.reading)).toBeNull();
    expect(labels.reading).toContain("Nothing is marked, moved or deleted");
    expect(labels.providers).toContain("Outlook.com, Hotmail and Microsoft 365 cannot connect yet");
    expect(labels.providers).toContain("app password");
    expect(labels.providers).toContain("2-Step Verification");
  });

  it("says it needs a connection while offline", async () => {
    setOnline(false);
    renderSection();
    expect(await screen.findByText(labels.offline)).toBeTruthy();
  });
});
