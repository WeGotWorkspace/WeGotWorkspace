import { describe, expect, it } from "vitest";
import {
  appleContactsCreateInput,
  appleContactsFailure,
  appleContactsPasswordName,
  appleContactsOwnPasswordIds,
  appleContactsOwner,
  appleContactsScope,
  appPasswordServesBook,
  isTeamAddressBookId,
} from "@/contacts-core/src/contacts-apple-contacts";
import { defaultContactsLabels as labels } from "@/contacts-core/src/contacts-labels";
import { AppPasswordThrottledError, APP_PASSWORD_NAME_MAX } from "@/lib/api/wgw/app-passwords";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

describe("isTeamAddressBookId", () => {
  it("is true only for Team address books", () => {
    expect(isTeamAddressBookId("group-design")).toBe(true);
    expect(isTeamAddressBookId("group-")).toBe(false);
    expect(isTeamAddressBookId("default")).toBe(false);
    expect(isTeamAddressBookId("shared-4")).toBe(false);
  });
});

describe("appleContactsPasswordName", () => {
  it("names the password after the address book", () => {
    expect(appleContactsPasswordName(" Design ")).toBe("Design contacts");
  });

  it("cuts a long name to what the server stores", () => {
    const name = appleContactsPasswordName("x".repeat(100));
    expect(name.length).toBe(APP_PASSWORD_NAME_MAX);
    expect(name.endsWith("…")).toBe(true);
  });
});

describe("appleContactsCreateInput", () => {
  const book = { id: "group-design", name: "Design" };

  it("scopes to the one address book", () => {
    expect(appleContactsScope("group-design")).toEqual({
      apps: ["contacts"],
      owner: "group-design",
    });
  });

  it("sends the account password when two-factor is off", () => {
    expect(appleContactsCreateInput(book, "pw", false)).toEqual({
      name: "Design contacts",
      currentPassword: "pw",
      scope: { apps: ["contacts"], owner: "group-design" },
    });
  });

  it("sends a code without spaces when two-factor is on", () => {
    expect(appleContactsCreateInput(book, "123 456", true)).toEqual({
      name: "Design contacts",
      code: "123456",
      scope: { apps: ["contacts"], owner: "group-design" },
    });
  });
});

describe("appleContactsFailure", () => {
  const now = new Date("2026-12-01T10:00:00").getTime();

  it("puts a wrong password under the field", () => {
    const error = new WgwRequestError("no", 403, "current_password_invalid");
    expect(appleContactsFailure(error, false, labels)).toEqual({
      field: "secret",
      message: labels.appleContactsWrongPassword,
      wrongCode: false,
    });
  });

  it("flags a wrong code for the clock hint", () => {
    const error = new WgwRequestError("no", 403, "mfa_code_invalid");
    expect(appleContactsFailure(error, true, labels)).toMatchObject({
      field: "secret",
      message: labels.appleContactsWrongCode,
      wrongCode: true,
    });
  });

  it("names the time a throttled try may repeat", () => {
    const failure = appleContactsFailure(
      new AppPasswordThrottledError("slow", 600, "throttled"),
      false,
      labels,
      now,
    );
    expect(failure.field).toBe("secret");
    expect(failure.message).toMatch(/^Too many tries\. Try again at /);
  });

  it("says too many tries without a time for a bare 429", () => {
    const failure = appleContactsFailure(new WgwRequestError("slow", 429), false, labels);
    expect(failure.message).toBe(labels.appleContactsThrottled(null));
  });

  it("shows the limit as a line in the dialog", () => {
    const error = new WgwRequestError("limit", 422, "app_password_limit");
    expect(appleContactsFailure(error, false, labels)).toMatchObject({
      field: "form",
      message: labels.appleContactsLimitReached(50),
    });
  });

  it("shows offline and unknown failures as a line in the dialog", () => {
    expect(appleContactsFailure(new TypeError("Failed to fetch"), false, labels)).toMatchObject({
      field: "form",
      message: labels.appleContactsOffline,
    });
    expect(appleContactsFailure(new WgwRequestError("boom", 500), false, labels)).toMatchObject({
      field: "form",
      message: labels.appleContactsCreateFailed,
    });
  });
});

describe("appPasswordServesBook", () => {
  const scope = (apps: string[] | null, owner: string | null) =>
    ({
      scope: { apps, owner, ownerName: null },
      available: true,
    }) as Parameters<typeof appPasswordServesBook>[0];

  it("maps the web app's books to the API's owners", () => {
    expect(appleContactsOwner("default")).toBe("personal");
    expect(appleContactsOwner("group-design")).toBe("group-design");
  });

  it("serves a Team book for every app or Contacts, for exactly its owner", () => {
    expect(appPasswordServesBook(scope(null, "group-design"), "group-design")).toBe(true);
    expect(appPasswordServesBook(scope(["contacts"], "group-design"), "group-design")).toBe(true);
    expect(
      appPasswordServesBook(scope(["calendar", "contacts"], "group-design"), "group-design"),
    ).toBe(true);
  });

  it("does not count a password for every owner, another owner, no Contacts, or an unavailable book", () => {
    expect(appPasswordServesBook(scope(null, null), "group-design")).toBe(false);
    expect(appPasswordServesBook(scope(["contacts"], null), "group-design")).toBe(false);
    expect(appPasswordServesBook(scope(["contacts"], "group-sales"), "group-design")).toBe(false);
    expect(appPasswordServesBook(scope(["contacts"], "personal"), "group-design")).toBe(false);
    expect(appPasswordServesBook(scope(["calendar"], "group-design"), "group-design")).toBe(false);
    expect(
      appPasswordServesBook(
        { ...scope(["contacts"], "group-design"), available: false },
        "group-design",
      ),
    ).toBe(false);
  });

  it("serves the Personal book for the personal owner", () => {
    expect(appPasswordServesBook(scope(["contacts"], "personal"), "default")).toBe(true);
    expect(appPasswordServesBook(scope(["contacts"], "group-design"), "default")).toBe(false);
  });
});

describe("appleContactsOwnPasswordIds", () => {
  const pw = (id: string, apps: string[] | null, owner: string | null) =>
    ({ id, scope: { apps, owner, ownerName: null } }) as Parameters<
      typeof appleContactsOwnPasswordIds
    >[0][number];

  it("picks Contacts-only passwords for exactly this book's owner", () => {
    const rows = [
      pw("1", ["contacts"], "group-design"),
      pw("2", ["contacts"], "group-design"),
      pw("3", null, "group-design"),
      pw("4", ["contacts"], null),
      pw("5", ["contacts"], "group-sales"),
      pw("6", ["contacts", "calendar"], "group-design"),
      pw("7", ["calendar"], "group-design"),
    ];
    expect(appleContactsOwnPasswordIds(rows, "group-design")).toEqual(["1", "2"]);
    expect(appleContactsOwnPasswordIds([pw("8", ["contacts"], "personal")], "default")).toEqual([
      "8",
    ]);
  });
});
