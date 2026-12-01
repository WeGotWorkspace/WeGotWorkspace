import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMockAppPasswordOperations,
  MOCK_ACCOUNT_PASSWORD,
  MOCK_APP_PASSWORDS,
} from "@/lib/api/mock/app-passwords";
import {
  AppPasswordThrottledError,
  formatAppPassword,
  type AppPassword,
} from "@/lib/api/wgw/app-passwords";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { createMockProjectOperations } from "@/lib/api/mock/projects";
import { createProjectsStore } from "@/lib/projects/projects-store";
import { MOCK_SIGN_IN } from "@/lib/api/mock/sign-in";
import { createMockTwoFactorOperations } from "@/lib/api/mock/two-factor-settings";
import { twoFactorLabels } from "@/two-factor-ui/src/two-factor-labels";
import { twoFactorSettingsLabels } from "@/settings-core/src/settings-two-factor-labels";
import { appPasswordLabels as labels } from "@/settings-core/src/settings-app-passwords-labels";
import { SettingsSecurityPane } from "@/settings-core/src/settings-security-pane";
import { appPasswordLastUsed } from "@/settings-core/src/settings-app-passwords-table";
import {
  appPasswordCreateFieldError,
  appPasswordFormSchema,
} from "@/settings-core/src/use-settings-app-passwords";
import { TooltipProvider } from "@/ui/tooltip";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ showSuccess: toast.success, showError: toast.error }),
}));

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function renderPane(rows: AppPassword[] = MOCK_APP_PASSWORDS, options = {}, twoFactorOn = false) {
  const operations = createMockAppPasswordOperations(rows, options);
  vi.spyOn(operations, "create");
  vi.spyOn(operations, "revoke");
  render(
    <TooltipProvider>
      <SettingsSecurityPane
        operations={operations}
        projects={createProjectsStore(createMockProjectOperations(), () => "ada")}
        twoFactor={{
          operations: createMockTwoFactorOperations({
            enabled: twoFactorOn,
            recoveryCodesRemaining: twoFactorOn ? 10 : null,
          }),
        }}
      />
    </TooltipProvider>,
  );
  return operations;
}

/** Radix Select in jsdom: open with the keyboard, pick with pointer events. */
async function chooseScope(option: string): Promise<void> {
  const trigger = screen.getByRole("combobox", { name: labels.scopeLabel });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerUp(item);
  fireEvent.click(item);
}

/** Radix menu in jsdom: the trigger opens on the keyboard. */
async function openRowMenu(name: string): Promise<void> {
  const trigger = await screen.findByRole("button", { name: labels.moreOptions(name) });
  fireEvent.keyDown(trigger, { key: "Enter" });
}

async function revokeRow(name: string): Promise<void> {
  await openRowMenu(name);
  fireEvent.click(await screen.findByRole("menuitem", { name: labels.removeButton }));
}

const teamSelect = () => screen.getByRole("combobox", { name: labels.teamLabel });

async function chooseTeam(option: string): Promise<void> {
  fireEvent.keyDown(teamSelect(), { key: "ArrowDown" });
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerUp(item);
  fireEvent.click(item);
}

function type(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function openCreate(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: labels.newButton }));
  return screen.findByRole("dialog");
}

beforeEach(() => {
  // Radix Select asks for these; jsdom has neither.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  setOnline(true);
  toast.success.mockClear();
  toast.error.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("appPasswordFormSchema scope", () => {
  const base = { name: "Phone", team: "all", currentPassword: "x", code: "" };

  it("takes the three choices the dialog offers", () => {
    for (const scope of ["all", "carddav", "caldav"]) {
      expect(appPasswordFormSchema.safeParse({ ...base, scope }).success).toBe(true);
    }
  });

  it("refuses Files, Meet and anything else", () => {
    for (const scope of ["files", "meet", ""]) {
      expect(appPasswordFormSchema.safeParse({ ...base, scope }).success).toBe(false);
    }
  });
});

describe("appPasswordLastUsed", () => {
  const now = new Date(2026, 10, 20, 12, 0);
  const row: AppPassword = {
    id: 1,
    name: "Phone",
    createdAt: new Date(2026, 10, 20, 9, 0).toISOString(),
    lastUsedAt: null,
    lastUsedClient: null,
    scope: { service: "all", collection: null, collectionName: null },
    available: true,
  };

  it("says Never for one that was not used", () => {
    expect(appPasswordLastUsed(row, now)).toBe(labels.never);
  });

  it("says how long ago it was used", () => {
    const used = { ...row, lastUsedAt: new Date(2026, 10, 18, 9, 0).toISOString() };
    expect(appPasswordLastUsed(used, now)).toBe("2 days ago");
  });
});

describe("formatAppPassword", () => {
  it("groups sixteen letters in fours and ignores spaces already there", () => {
    expect(formatAppPassword("abcdefghijklmnop")).toBe("abcd efgh ijkl mnop");
    expect(formatAppPassword("abcd efgh ijkl mnop")).toBe("abcd efgh ijkl mnop");
    expect(formatAppPassword("")).toBe("");
  });
});

describe("appPasswordCreateFieldError", () => {
  it("says the account password is wrong on a 403", () => {
    expect(
      appPasswordCreateFieldError(new WgwRequestError("x", 403, "current_password_invalid")),
    ).toBe(labels.wrongPassword);
  });

  it("says when to try again on a 429, from Retry-After", () => {
    const now = new Date(2026, 10, 19, 22, 0).getTime();
    const message = appPasswordCreateFieldError(
      new AppPasswordThrottledError("x", 15 * 60, "throttled"),
      now,
    );
    const at = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
      now + 15 * 60 * 1000,
    );
    expect(message).toBe(labels.throttled(at));
  });

  it("says to try later on a 429 without Retry-After", () => {
    expect(appPasswordCreateFieldError(new AppPasswordThrottledError("x", null, "throttled"))).toBe(
      labels.throttled(null),
    );
  });

  it("leaves other failures to the toast", () => {
    expect(appPasswordCreateFieldError(new WgwRequestError("x", 500))).toBeNull();
    expect(appPasswordCreateFieldError(new TypeError("Failed to fetch"))).toBeNull();
  });
});

describe("SettingsSecurityPane", () => {
  it("lists app passwords in a table: name, access, last used", async () => {
    renderPane();
    expect(await screen.findByText("iPhone calendar")).toBeTruthy();
    const headers = screen.getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers.slice(0, 3)).toEqual([
      labels.columnName,
      labels.columnAccess,
      labels.columnLastUsed,
    ]);
    expect(screen.getAllByRole("row")).toHaveLength(MOCK_APP_PASSWORDS.length + 1);
    expect(screen.queryByText(/app passwords$/)).toBeNull();
    // The app that signed in last is in the cell's tooltip, not in the cell.
    expect(screen.getAllByTitle("Mac OS X/26.1 AddressBook/2250").length).toBeGreaterThan(0);
  });

  it("shows what each password reaches: app, then the book or that it is gone", async () => {
    renderPane();
    await screen.findByText("Design contacts");
    const access = (name: string) =>
      within(screen.getByText(name).closest("tr")!).getAllByRole("cell")[1]!.textContent;
    // Never "All apps": every app the password reaches, by the suite's names, in its order.
    expect(access("Thunderbird on the laptop")).toBe(
      "Contacts, Calendar, Tasks, Notes, Drive, Meet",
    );
    expect(access("Android contacts")).toBe("Contacts");
    // Each icon is an image named after its app.
    expect(
      within(screen.getByText("iPhone calendar").closest("tr")!)
        .getAllByRole("img")
        .map((icon) => icon.getAttribute("aria-label")),
    ).toEqual(["Calendar", "Tasks", "Notes"]);
    expect(access("iPhone calendar")).toBe("Calendar, Tasks, Notes");
    expect(access("Design contacts")).toBe(`Contacts${labels.accessIn("Design")}`);
    expect(access("Mac Contacts")).toBe(`Contacts${labels.accessIn("Personal")}`);
    expect(access("Old project contacts")).toBe(`Contacts${labels.scopeUnavailable}`);
  });

  it("says Never for an app password that was never used", async () => {
    renderPane();
    expect((await screen.findAllByText(labels.never)).length).toBeGreaterThan(0);
  });

  it("opens a row menu with Revoke only", async () => {
    renderPane();
    await openRowMenu("Mac Contacts");
    expect(await screen.findByRole("menuitem", { name: labels.removeButton })).toBeTruthy();
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  });

  it("shows the empty state without a Revoke all button", async () => {
    renderPane([]);
    expect(await screen.findByRole("button", { name: labels.newButton })).toBeTruthy();
  });

  it("shows a retry when the list cannot load", async () => {
    renderPane([], { failList: true });
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(labels.loadFailed)).toBeTruthy();
  });

  it("creates one, shows the password once in groups of four, and forgets it on Done", async () => {
    const operations = renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "  Phone  ");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));

    const secret = (await screen.findByLabelText(labels.createdLabel)) as HTMLInputElement;
    expect(secret.value).toMatch(/^[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}$/);
    expect(operations.create).toHaveBeenCalledWith({
      name: "Phone",
      currentPassword: MOCK_ACCOUNT_PASSWORD,
    });

    fireEvent.click(screen.getByRole("button", { name: labels.done }));
    await waitFor(() => expect(screen.queryByLabelText(labels.createdLabel)).toBeNull());
    expect(await screen.findByText("Phone")).toBeTruthy();

    // Opening again starts empty: the plaintext is gone.
    const again = await openCreate();
    expect(within(again).queryByLabelText(labels.createdLabel)).toBeNull();
    expect((screen.getByLabelText(labels.nameLabel) as HTMLInputElement).value).toBe("");
  });

  it("offers All apps, Contacts and Calendars, Tasks & Notes, with All apps first", async () => {
    renderPane([]);
    await openCreate();
    const trigger = screen.getByRole("combobox", { name: labels.scopeLabel });
    expect(trigger.textContent).toBe(labels.scopeAll);
    expect(screen.getByText(labels.scopeDescription)).toBeTruthy();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual([labels.scopeAll, labels.scopeContacts, labels.scopeCalendars]);
  });

  it("sends a scope for Contacts and none for All apps, and starts at All apps again", async () => {
    const operations = renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    await chooseScope(labels.scopeContacts);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    await screen.findByLabelText(labels.createdLabel);
    expect(operations.create).toHaveBeenCalledWith({
      name: "Phone",
      currentPassword: MOCK_ACCOUNT_PASSWORD,
      scope: { service: "carddav", collection: null },
    });
    fireEvent.click(screen.getByRole("button", { name: labels.done }));

    // The new row carries the chip, and the dialog opens at All apps again.
    expect(await screen.findByText(labels.scopeContacts)).toBeTruthy();
    await openCreate();
    expect(screen.getByRole("combobox", { name: labels.scopeLabel }).textContent).toBe(
      labels.scopeAll,
    );
  });

  it("limits a Contacts password to a Team, Personal or all, with the ids the web app uses", async () => {
    const operations = renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    // Not for All apps: disabled, showing All.
    expect(teamSelect().hasAttribute("disabled")).toBe(true);
    expect(teamSelect().textContent).toBe(labels.teamAll);
    await chooseScope(labels.scopeContacts);
    expect(teamSelect().hasAttribute("disabled")).toBe(false);
    fireEvent.keyDown(teamSelect(), { key: "ArrowDown" });
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual([labels.teamAll, labels.teamPersonal, "Design", "Sales"]);
    const design = screen.getByRole("option", { name: "Design" });
    fireEvent.pointerUp(design);
    fireEvent.click(design);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    await screen.findByLabelText(labels.createdLabel);
    expect(operations.create).toHaveBeenCalledWith({
      name: "Phone",
      currentPassword: MOCK_ACCOUNT_PASSWORD,
      scope: { service: "carddav", collection: "group-design" },
    });
  });

  it("sends Personal as the default address book", async () => {
    const operations = renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    await chooseScope(labels.scopeContacts);
    await chooseTeam(labels.teamPersonal);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    await screen.findByLabelText(labels.createdLabel);
    expect(operations.create).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { service: "carddav", collection: "default" } }),
    );
  });

  it("puts the Team back to All when Access moves away from Contacts", async () => {
    const operations = renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    await chooseScope(labels.scopeContacts);
    await chooseTeam("Sales");
    await chooseScope(labels.scopeCalendars);
    expect(teamSelect().hasAttribute("disabled")).toBe(true);
    expect(teamSelect().textContent).toBe(labels.teamAll);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    await screen.findByLabelText(labels.createdLabel);
    expect(operations.create).toHaveBeenCalledWith({
      name: "Phone",
      currentPassword: MOCK_ACCOUNT_PASSWORD,
      scope: { service: "caldav", collection: null },
    });
  });

  it("sends no scope when it stays at All apps", async () => {
    const operations = renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    await screen.findByLabelText(labels.createdLabel);
    expect(operations.create).toHaveBeenCalledWith({
      name: "Phone",
      currentPassword: MOCK_ACCOUNT_PASSWORD,
    });
  });

  it("copies the password without spaces", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    fireEvent.click(await screen.findByRole("button", { name: labels.copy }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(labels.copied));
    expect(writeText.mock.calls[0]?.[0]).toMatch(/^[a-z]{16}$/);
  });

  it("asks for a name and the account password before calling the server", async () => {
    const operations = renderPane([]);
    const dialog = await openCreate();
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    expect(await screen.findByText(labels.nameRequired)).toBeTruthy();
    expect(screen.getByText(labels.currentPasswordRequired)).toBeTruthy();
    expect(operations.create).not.toHaveBeenCalled();
  });

  it("shows a wrong account password inline and keeps the dialog open", async () => {
    renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, "wrong");
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    expect(await within(dialog).findByText(labels.wrongPassword)).toBeTruthy();
    expect(screen.queryByLabelText(labels.createdLabel)).toBeNull();
  });

  it("says when to try again when the sign-in limit is reached", async () => {
    renderPane([]);
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, "throttled");
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    expect(await within(dialog).findByText(/^Too many tries\. Try again at .+\.$/)).toBeTruthy();
  });

  it("says to remove one first at the limit of 50", async () => {
    const operations = renderPane([]);
    vi.mocked(operations.create).mockRejectedValueOnce(
      new WgwRequestError("x", 422, "app_password_limit"),
    );
    const dialog = await openCreate();
    type(labels.nameLabel, "Phone");
    type(labels.currentPasswordLabel, MOCK_ACCOUNT_PASSWORD);
    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(labels.limitReached(50)));
  });

  describe("with two-factor on", () => {
    async function openCreateWithCode(): Promise<HTMLElement> {
      await screen.findByText(twoFactorSettingsLabels.statusOn);
      const dialog = await openCreate();
      expect(within(dialog).queryByLabelText(labels.currentPasswordLabel)).toBeNull();
      type(labels.nameLabel, "Phone");
      return dialog;
    }

    it("asks for a current code instead of the account password", async () => {
      const operations = renderPane([], {}, true);
      const dialog = await openCreateWithCode();
      fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
      expect(await within(dialog).findByText(twoFactorSettingsLabels.codeRequired)).toBeTruthy();
      expect(operations.create).not.toHaveBeenCalled();

      type(twoFactorLabels.codeLabel, "123 456");
      expect(await screen.findByLabelText(labels.createdLabel)).toBeTruthy();
      expect(operations.create).toHaveBeenCalledWith({ name: "Phone", code: MOCK_SIGN_IN.code });
    });

    it("shows a wrong code with the phone-clock hint, like replacing recovery codes", async () => {
      renderPane([], {}, true);
      const dialog = await openCreateWithCode();
      type(twoFactorLabels.codeLabel, "654321");
      expect(await within(dialog).findByText(twoFactorSettingsLabels.wrongCode)).toBeTruthy();
      expect(within(dialog).getByText(twoFactorLabels.clockHint)).toBeTruthy();
      expect(screen.queryByLabelText(labels.createdLabel)).toBeNull();
    });

    it("says when to try again when codes are paused", async () => {
      renderPane([], {}, true);
      const dialog = await openCreateWithCode();
      type(twoFactorLabels.codeLabel, MOCK_SIGN_IN.throttledCode);
      expect(await within(dialog).findByText(/^Too many tries\. Try again at /)).toBeTruthy();
    });
  });

  it("revokes one app password after a confirm", async () => {
    const operations = renderPane();
    await revokeRow("Android contacts");
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText(labels.removeTitle("Android contacts"))).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: labels.removeConfirm }));
    await waitFor(() => expect(screen.queryByText("Android contacts")).toBeNull());
    expect(operations.revoke).toHaveBeenCalledWith(1);
    expect(toast.success).toHaveBeenCalledWith(labels.removed);
  });

  it("keeps the row when Cancel is chosen", async () => {
    const operations = renderPane();
    await revokeRow("Android contacts");
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: labels.cancel }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(operations.revoke).not.toHaveBeenCalled();
    expect(screen.getByText("Android contacts")).toBeTruthy();
  });

  it("keeps the rows and says so when removing fails", async () => {
    const operations = renderPane();
    vi.mocked(operations.revoke).mockRejectedValueOnce(new WgwRequestError("x", 500));
    await revokeRow("Android contacts");
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: labels.removeConfirm }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(labels.removeFailed));
    expect(screen.getByText("Android contacts")).toBeTruthy();
  });
});
