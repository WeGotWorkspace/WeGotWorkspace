// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultMailAccountId,
  defaultSignatureFor,
  MAIL_PREFS_DEFAULT,
  readMailPrefs,
  signaturesFor,
} from "@/lib/mail-prefs";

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

describe("mail prefs: signatures", () => {
  it("turns the old one-per-mailbox texts into signatures for that mailbox", () => {
    localStorage.setItem(
      "wgw.mail.prefs",
      JSON.stringify({ signatures: { acc1: "Alex", acc2: "  " } }),
    );
    expect(readMailPrefs().signatures).toEqual([
      { id: "sig-acc1", name: "Signature", text: "Alex", accountIds: ["acc1"] },
    ]);
  });

  it("offers a mailbox the signatures for it, in order; the first is the default", () => {
    localStorage.setItem(
      "wgw.mail.prefs",
      JSON.stringify({
        signatures: [
          { id: "a", name: "Work", text: "A", accountIds: ["team"] },
          { id: "b", name: "Short", text: "B", accountIds: ["me", "team"] },
          { id: "c", name: "Empty", text: " ", accountIds: ["me"] },
        ],
      }),
    );
    const prefs = readMailPrefs();
    expect(signaturesFor(prefs, "team").map((s) => s.id)).toEqual(["a", "b"]);
    expect(defaultSignatureFor(prefs, "me")?.id).toBe("b");
    expect(defaultSignatureFor(prefs, "other")).toBeNull();
  });
});

describe("defaultMailAccountId", () => {
  const accounts = [
    { id: "team", kind: "team" },
    { id: "me", kind: "personal" },
  ];

  it("is the chosen mailbox while it exists, else the personal one", () => {
    expect(defaultMailAccountId({ defaultAccountId: "team" }, accounts)).toBe("team");
    expect(defaultMailAccountId({ defaultAccountId: null }, accounts)).toBe("me");
    expect(defaultMailAccountId({ defaultAccountId: "gone" }, accounts)).toBe("me");
    expect(defaultMailAccountId({ defaultAccountId: null }, [])).toBeNull();
  });
});
