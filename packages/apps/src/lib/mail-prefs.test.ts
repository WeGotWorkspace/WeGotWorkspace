// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultMailAccountId,
  legacyMailSignaturesOnDevice,
  MAIL_PREFS_DEFAULT,
  readMailPrefs,
  writeMailPrefs,
} from "@/lib/mail-prefs";
import { defaultSignatureFor, signaturesFor } from "@/lib/mail/mail-signatures";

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

describe("mail prefs: signatures kept on this device before the account", () => {
  it("turns the old one-per-mailbox texts into signatures for that mailbox", () => {
    localStorage.setItem(
      "wgw.mail.prefs",
      JSON.stringify({ signatures: { acc1: "Alex", acc2: "  " } }),
    );
    expect(legacyMailSignaturesOnDevice.read()).toEqual([
      { id: "sig-acc1", name: "Signature", text: "Alex", accountIds: ["acc1"] },
    ]);
  });

  it("reads the list, keeps it through a prefs save, and forgets only the signatures", () => {
    localStorage.setItem(
      "wgw.mail.prefs",
      JSON.stringify({
        threaded: false,
        signatures: [
          { id: "a", name: "Work", text: "A", accountIds: ["team"] },
          { id: "c", name: "Empty", text: " ", accountIds: ["me"] },
        ],
      }),
    );
    writeMailPrefs({ ...readMailPrefs(), remoteImages: "never" });
    expect(legacyMailSignaturesOnDevice.read().map((s) => s.id)).toEqual(["a"]);

    legacyMailSignaturesOnDevice.forget();
    expect(legacyMailSignaturesOnDevice.read()).toEqual([]);
    expect(readMailPrefs()).toMatchObject({ threaded: false, remoteImages: "never" });
  });
});

describe("signatures for a mailbox", () => {
  it("offers a mailbox the signatures for it, in order; the first is the default", () => {
    const signatures = [
      { id: "a", name: "Work", text: "A", accountIds: ["team"] },
      { id: "b", name: "Short", text: "B", accountIds: ["me", "team"] },
    ];
    expect(signaturesFor(signatures, "team").map((s) => s.id)).toEqual(["a", "b"]);
    expect(defaultSignatureFor(signatures, "me")?.id).toBe("b");
    expect(defaultSignatureFor(signatures, "other")).toBeNull();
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
