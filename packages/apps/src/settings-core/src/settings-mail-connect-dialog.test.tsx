import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  MailAccountDiscovery,
  MailAccountOperations,
  MailAccountOwner,
  MailAccountRecord,
} from "@/lib/api/wgw/mail-account";
import { mailAccountLabels } from "@/settings-core/src/settings-mail-account-form";
import { SettingsMailAccountPane } from "@/settings-core/src/settings-mail-account-pane";
import { mailConnectLabels as labels } from "@/settings-core/src/settings-mail-connect-flow";
import { TooltipProvider } from "@/ui/tooltip";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ showSuccess: toast.success, showError: toast.error }),
}));

const USER = { displayName: "Bob", email: "bob@example.net" };

function account(owner: MailAccountOwner): MailAccountRecord {
  return {
    accountId: "mail-test000001",
    kind: owner.kind,
    teamSlug: owner.kind === "team" ? owner.teamSlug : null,
    name: "Bob",
    email: "bob@example.net",
    imap: { host: "imap.example.net", port: 993, security: "ssl", username: "bob@example.net" },
    smtp: { host: "smtp.example.net", port: 465, security: "ssl", username: null },
    passwordSet: true,
    smtpPasswordSet: false,
    status: "ok",
    lastError: null,
    lastFetchedAt: null,
    driveFolder: null,
  };
}

function answer(
  outcome: MailAccountDiscovery["outcome"],
  extra: Partial<MailAccountDiscovery> = {},
): MailAccountDiscovery {
  return {
    outcome,
    account: null,
    provider: null,
    suggestion: { imap: null, smtp: null },
    ...extra,
  };
}

/** Operations whose `discover` answers from `answers`, one per call. */
function operations(answers: MailAccountDiscovery[], connected = false) {
  const owner: MailAccountOwner = { kind: "personal" };
  let stored: MailAccountRecord | null = connected ? account(owner) : null;
  const ops: MailAccountOperations = {
    load: vi.fn(async () => ({ account: stored })),
    save: vi.fn(async () => {
      stored = account(owner);
      return { account: stored };
    }),
    discover: vi.fn(async () => {
      const next = answers.shift() ?? answer("not_found");
      if (next.outcome === "connected") {
        stored = account(owner);
        return { ...next, account: stored };
      }
      return next;
    }),
    test: vi.fn(async () => ({ account: stored })),
    chooseDriveFolder: vi.fn(async () => ({ account: stored })),
    disconnect: vi.fn(async () => undefined),
  };
  return ops;
}

function renderPane(ops: MailAccountOperations) {
  render(
    <TooltipProvider>
      <SettingsMailAccountPane groups={[]} user={USER} operationsFor={() => ops} />
    </TooltipProvider>,
  );
}

async function openConnect(): Promise<HTMLElement> {
  fireEvent.click(
    await screen.findByRole("button", { name: `${mailAccountLabels.connect}: Your mailbox` }),
  );
  return screen.findByRole("dialog");
}

function field(label: string): HTMLInputElement {
  return within(screen.getByRole("dialog")).getByLabelText(label) as HTMLInputElement;
}

function type(label: string, value: string): void {
  fireEvent.change(field(label), { target: { value } });
}

function press(name: string): void {
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
}

function heading(): string {
  return within(screen.getByRole("dialog")).getByRole("heading", { level: 2 }).textContent ?? "";
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Connect mailbox dialog", () => {
  it("connects from the name, address and password alone", async () => {
    const ops = operations([answer("connected")]);
    renderPane(ops);
    await openConnect();

    expect(heading()).toBe("Your mailbox");
    expect(field(mailAccountLabels.name).value).toBe("Bob");
    expect(field(mailAccountLabels.email).value).toBe("bob@example.net");
    type(labels.signIn.password, "mailbox-pass");
    press(labels.connect);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ops.discover).toHaveBeenCalledWith({
      name: "Bob",
      email: "bob@example.net",
      password: "mailbox-pass",
    });
    expect(ops.save).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(mailAccountLabels.connected);
    expect(await screen.findByText(mailAccountLabels.tag.connected)).toBeTruthy();
  });

  it("says it is looking while the server searches", async () => {
    const ops = operations([]);
    let release: (value: MailAccountDiscovery) => void = () => undefined;
    ops.discover = vi.fn(() => new Promise<MailAccountDiscovery>((resolve) => (release = resolve)));
    renderPane(ops);
    await openConnect();
    type(labels.signIn.password, "mailbox-pass");
    press(labels.connect);

    expect(await screen.findByText(labels.signIn.searching)).toBeTruthy();
    expect(
      within(screen.getByRole("dialog")).getByRole("button", { name: labels.connecting }),
    ).toHaveProperty("disabled", true);
    release(answer("auth_failed"));
    await waitFor(() => expect(screen.queryByText(labels.signIn.searching)).toBeNull());
  });

  it("stays on step 1 when the password is refused", async () => {
    const ops = operations([answer("auth_failed")]);
    renderPane(ops);
    await openConnect();
    type(labels.signIn.password, "typo");
    press(labels.connect);

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", labels.passwordWrong);
    expect(heading()).toBe("Your mailbox");
    expect(field(labels.signIn.password).value).toBe("typo");
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("opens the full settings after a refusal, with the refused server prefilled", async () => {
    const ops = operations([
      answer("auth_failed", {
        suggestion: {
          imap: { host: "imap.example.net", port: 993, security: "ssl", username: "bob" },
          smtp: { host: "smtp.example.net", port: 465, security: "ssl", username: "bob" },
        },
      }),
    ]);
    renderPane(ops);
    await openConnect();
    type(labels.signIn.password, "mailbox-pass");
    press(labels.connect);
    await screen.findByRole("alert");
    press(labels.enterSettings);

    expect(heading()).toBe(labels.manual.title);
    const hosts = within(screen.getByRole("dialog")).getAllByLabelText(mailAccountLabels.host);
    expect(hosts.map((input) => (input as HTMLInputElement).value)).toEqual([
      "imap.example.net",
      "smtp.example.net",
    ]);
    const users = within(screen.getByRole("dialog")).getAllByLabelText("Username");
    fireEvent.change(users[0], { target: { value: "provider-user-7" } });
    press(labels.connect);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ops.save).toHaveBeenCalledWith(
      expect.objectContaining({
        imap: expect.objectContaining({ host: "imap.example.net", username: "provider-user-7" }),
      }),
    );
  });

  it("explains an app password with the provider's help page", async () => {
    const ops = operations([
      answer("app_password", {
        provider: { name: "Gmail", helpUrl: "https://support.google.com/accounts/answer/185833" },
      }),
    ]);
    renderPane(ops);
    await openConnect();
    type(labels.signIn.password, "account-password");
    press(labels.connect);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(labels.appPassword("Gmail"));
    expect(within(alert).getByRole("link", { name: labels.appPasswordLink })).toHaveProperty(
      "href",
      "https://support.google.com/accounts/answer/185833",
    );
    expect(heading()).toBe("Your mailbox");
  });

  it("asks for an empty field before asking the server", async () => {
    const ops = operations([]);
    renderPane(ops);
    await openConnect();
    press(labels.connect);

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", labels.signIn.required);
    expect(ops.discover).not.toHaveBeenCalled();
  });

  it("says Outlook, Hotmail and Live are not supported yet, without asking the server", async () => {
    const ops = operations([]);
    renderPane(ops);
    await openConnect();
    type(mailAccountLabels.email, "bob@Hotmail.co.uk");
    type(labels.signIn.password, "mailbox-pass");
    press(labels.connect);

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", labels.microsoftNotYet);
    expect(ops.discover).not.toHaveBeenCalled();
    expect(heading()).toBe("Your mailbox");
  });

  it("moves to the two host names, then to every setting, prefilled each time", async () => {
    const ops = operations([
      answer("not_found", {
        suggestion: {
          imap: {
            host: "imap.example.net",
            port: 993,
            security: "ssl",
            username: "bob@example.net",
          },
          smtp: {
            host: "smtp.example.net",
            port: 465,
            security: "ssl",
            username: "bob@example.net",
          },
        },
      }),
      answer("not_found", {
        suggestion: {
          imap: { host: "in.example.org", port: 1993, security: "ssl", username: "bob" },
          smtp: { host: "out.example.org", port: 587, security: "starttls", username: "bob" },
        },
      }),
    ]);
    renderPane(ops);
    await openConnect();
    type(labels.signIn.password, "mailbox-pass");
    press(labels.connect);

    await waitFor(() => expect(heading()).toBe(labels.servers.title));
    expect(field(labels.servers.imapHost).value).toBe("imap.example.net");
    expect(field(labels.servers.smtpHost).value).toBe("smtp.example.net");
    type(labels.servers.imapHost, "in.example.org");
    type(labels.servers.smtpHost, "out.example.org");
    press(labels.connect);

    await waitFor(() => expect(heading()).toBe(labels.manual.title));
    expect(ops.discover).toHaveBeenLastCalledWith({
      name: "Bob",
      email: "bob@example.net",
      password: "mailbox-pass",
      imapHost: "in.example.org",
      smtpHost: "out.example.org",
    });
    expect(screen.getByRole("alert").textContent).toBe(labels.manual.notFound);
    const hosts = within(screen.getByRole("dialog")).getAllByLabelText(mailAccountLabels.host);
    expect(hosts.map((input) => (input as HTMLInputElement).value)).toEqual([
      "in.example.org",
      "out.example.org",
    ]);
    const ports = within(screen.getByRole("dialog")).getAllByLabelText("Port");
    expect(ports.map((input) => (input as HTMLInputElement).value)).toEqual(["1993", ""]);
    const users = within(screen.getByRole("dialog")).getAllByLabelText("Username");
    expect(users.map((input) => (input as HTMLInputElement).value)).toEqual(["bob", ""]);
    const passwords = within(screen.getByRole("dialog")).getAllByLabelText("Password");
    expect(passwords.map((input) => (input as HTMLInputElement).value)).toEqual([
      "mailbox-pass",
      "",
    ]);

    press(labels.connect);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ops.save).toHaveBeenCalledWith({
      name: "Bob",
      email: "bob@example.net",
      imap: {
        host: "in.example.org",
        security: "ssl",
        port: 1993,
        username: "bob",
        password: "mailbox-pass",
      },
      smtp: {
        host: "out.example.org",
        security: "starttls",
        port: 587,
        username: null,
        password: null,
      },
    });
  });

  it("goes from step 2 to step 3 with the refusal when the password is wrong there", async () => {
    const ops = operations([answer("not_found"), answer("auth_failed")]);
    renderPane(ops);
    await openConnect();
    type(labels.signIn.password, "mailbox-pass");
    press(labels.connect);
    await waitFor(() => expect(heading()).toBe(labels.servers.title));
    press(labels.connect);

    await waitFor(() => expect(heading()).toBe(labels.manual.title));
    expect(screen.getByRole("alert").textContent).toBe(labels.passwordWrong);
    press("Back");
    expect(heading()).toBe(labels.servers.title);
    press("Back");
    expect(heading()).toBe("Your mailbox");
  });

  it("edits a connected mailbox with the full form, not the steps", async () => {
    const ops = operations([], true);
    renderPane(ops);
    fireEvent.click(
      await screen.findByRole("button", { name: `${mailAccountLabels.edit}: Your mailbox` }),
    );
    await screen.findByRole("dialog");

    expect(
      within(screen.getByRole("dialog")).getAllByLabelText(mailAccountLabels.host),
    ).toHaveLength(2);
    expect(within(screen.getByRole("dialog")).queryByText(labels.signIn.intro)).toBeNull();
  });
});
