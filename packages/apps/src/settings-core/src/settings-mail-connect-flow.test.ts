import { describe, expect, it } from "vitest";
import {
  isMicrosoftPersonalAddress,
  mailConnectLabels,
  noticeFor,
} from "@/settings-core/src/settings-mail-connect-flow";

describe("isMicrosoftPersonalAddress", () => {
  it.each([
    "a@outlook.com",
    "a@hotmail.com",
    "a@live.com",
    "a@msn.com",
    "a@hotmail.nl",
    "a@live.co.uk",
    "A@Outlook.COM ",
  ])("%s cannot connect with a password yet", (email) => {
    expect(isMicrosoftPersonalAddress(email)).toBe(true);
  });

  it.each(["a@example.com", "a@outlook.example.com", "a@mylive.com", "a@live.example", "no-at"])(
    "%s is left to discovery",
    (email) => {
      expect(isMicrosoftPersonalAddress(email)).toBe(false);
    },
  );
});

describe("noticeFor", () => {
  it("says a Microsoft 365 domain the server recognised cannot connect yet", () => {
    const discovery = {
      outcome: "not_supported",
      account: null,
      provider: null,
      suggestion: { imap: null, smtp: null },
    } as const;
    expect(noticeFor(discovery, "not found")).toEqual({
      kind: "error",
      text: mailConnectLabels.microsoftNotYet,
    });
  });
});
