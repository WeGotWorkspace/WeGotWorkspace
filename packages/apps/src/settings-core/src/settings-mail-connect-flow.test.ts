import { describe, expect, it } from "vitest";
import { isMicrosoftPersonalAddress } from "@/settings-core/src/settings-mail-connect-flow";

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
