import { describe, expect, it } from "vitest";
import { isEmailInUseMessage } from "@/lib/email-in-use";

describe("isEmailInUseMessage", () => {
  it("recognises the server's duplicate-email refusal", () => {
    expect(isEmailInUseMessage("That email address is already in use by another account.")).toBe(
      true,
    );
  });

  it("leaves username refusals alone", () => {
    expect(isEmailInUseMessage("That username is already taken.")).toBe(false);
  });
});
