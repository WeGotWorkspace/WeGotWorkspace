import { describe, expect, it } from "vitest";
import { enabledAddressBookIds, firstEnabledAddressBookId } from "./contacts-addressbook-ids";

describe("enabledAddressBookIds", () => {
  it("returns enabled ids only and ignores blank keys", () => {
    expect(enabledAddressBookIds({ default: true, work: false, " ": true })).toEqual(["default"]);
    expect(enabledAddressBookIds({ "group-admin": true, "group-administrators": true })).toEqual([
      "group-admin",
      "group-administrators",
    ]);
    expect(enabledAddressBookIds(null)).toEqual([]);
  });
});

describe("firstEnabledAddressBookId", () => {
  it("returns the first enabled book and skips disabled keys", () => {
    expect(firstEnabledAddressBookId({ default: true })).toBe("default");
    expect(firstEnabledAddressBookId({ work: false, "group-eng": true })).toBe("group-eng");
    expect(firstEnabledAddressBookId({ work: false })).toBeUndefined();
    expect(firstEnabledAddressBookId({})).toBeUndefined();
    expect(firstEnabledAddressBookId(null)).toBeUndefined();
  });
});
