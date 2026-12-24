// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { MAIL_PREFS_DEFAULT, readMailPrefs } from "@/lib/mail-prefs";

afterEach(() => localStorage.clear());

describe("mail prefs: remote images", () => {
  it("asks by default", () => {
    expect(MAIL_PREFS_DEFAULT.remoteImages).toBe("ask");
    expect(readMailPrefs().remoteImages).toBe("ask");
  });

  it("keeps a chosen Never or Always, and reads anything else as Ask", () => {
    localStorage.setItem("wgw.mail.prefs", JSON.stringify({ remoteImages: "never" }));
    expect(readMailPrefs().remoteImages).toBe("never");
    localStorage.setItem("wgw.mail.prefs", JSON.stringify({ remoteImages: "always" }));
    expect(readMailPrefs().remoteImages).toBe("always");
    localStorage.setItem("wgw.mail.prefs", JSON.stringify({ remoteImages: "sometimes" }));
    expect(readMailPrefs().remoteImages).toBe("ask");
  });
});
