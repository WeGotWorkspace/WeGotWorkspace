import { describe, expect, it } from "vitest";
import type { MailAccountRecord } from "@/lib/api/wgw/mail-account";
import {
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
