import { describe, expect, it } from "vitest";
import type { MailAccountRecord } from "@/lib/api/wgw/mail-account";
import {
  mailAccountToForm,
  mailAccountUpdateFromForm,
  type MailAccountFormValues,
} from "@/settings-core/src/settings-mail-account-form";

const saved = { accountId: "a1" } as unknown as MailAccountRecord;

function form(smtp: { username: string; password: string }): MailAccountFormValues {
  return {
    name: "Alex",
    email: "alex@example.nl",
    imap: { host: "mail.example.nl", security: "ssl", port: "", username: "alex", password: "" },
    smtp: { host: "smtp.example.nl", security: "ssl", port: "", ...smtp },
  };
}

describe("mailAccountUpdateFromForm, the outgoing login", () => {
  it("uses the incoming login: no username, the stored outgoing password dropped", () => {
    const update = mailAccountUpdateFromForm(form({ username: "", password: "" }), saved);
    expect(update?.smtp).toMatchObject({ username: null, password: null });
  });

  it("keeps a stored outgoing password with its own username", () => {
    const update = mailAccountUpdateFromForm(form({ username: "relay", password: "" }), saved);
    expect(update?.smtp.username).toBe("relay");
    expect(update?.smtp).not.toHaveProperty("password");
  });

  it("sends a typed outgoing password", () => {
    const update = mailAccountUpdateFromForm(form({ username: "relay", password: "s3" }), saved);
    expect(update?.smtp).toMatchObject({ username: "relay", password: "s3" });
  });
});

describe("mailAccountToForm, the outgoing login", () => {
  const stored = (smtpPasswordSet: boolean) =>
    ({
      accountId: "a1",
      name: "Alex",
      email: "alex@example.nl",
      smtpPasswordSet,
      imap: { host: "mail.example.nl", security: "ssl", port: 993, username: "alex" },
      smtp: { host: "smtp.example.nl", security: "ssl", port: 465, username: "alex" },
    }) as unknown as MailAccountRecord;

  it("shows the same login as blank only when no separate outgoing password is stored", () => {
    expect(mailAccountToForm(stored(false)).smtp.username).toBe("");
    expect(mailAccountToForm(stored(true)).smtp.username).toBe("alex");
  });

  it("an edit of an account with a separate outgoing password does not clear it", () => {
    const account = stored(true);
    const update = mailAccountUpdateFromForm(
      {
        ...mailAccountToForm(account),
        imap: { ...mailAccountToForm(account).imap, username: "alex" },
      },
      account,
    );
    expect(update?.smtp.username).toBe("alex");
    expect(update?.smtp).not.toHaveProperty("password");
  });
});
