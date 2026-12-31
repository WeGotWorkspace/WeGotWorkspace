import { afterEach, describe, expect, it } from "vitest";
import {
  CONTACTS_VIEW_PREFS_STORAGE_KEY,
  contactsHiddenAddressBooks,
  contactsViewPrefs,
} from "./contacts-view-prefs";

/** Written by the pre-#1636 store (hidden books, a colour, folded groups). */
const OLD_FORMAT =
  '{"hiddenAddressBookIds":["work"],"knownAddressBookIds":["default","work"],' +
  '"addressBookColors":{"default":"#ec4899"},"collapsedAddressBookIds":["default"]}';

describe("contactsViewPrefs binding", () => {
  afterEach(() => {
    window.localStorage.removeItem(CONTACTS_VIEW_PREFS_STORAGE_KEY);
  });

  it("reads every field the old store wrote, except the dropped book colours", () => {
    window.localStorage.setItem("wgw.ui.contacts.viewPrefs", OLD_FORMAT);
    expect(contactsViewPrefs.read()).toEqual({
      hiddenAddressBookIds: ["work"],
      knownAddressBookIds: ["default", "work"],
      collapsedAddressBookIds: ["default"],
    });
    expect(contactsHiddenAddressBooks.read()).toEqual({
      hiddenIds: ["work"],
      knownIds: ["default", "work"],
    });
  });

  it("drops empty ids", () => {
    expect(
      contactsViewPrefs.parse(JSON.stringify({ collapsedAddressBookIds: ["default", ""] })),
    ).toEqual({ collapsedAddressBookIds: ["default"] });
  });

  it("removes stored book colours on the next write", () => {
    window.localStorage.setItem("wgw.ui.contacts.viewPrefs", OLD_FORMAT);
    contactsHiddenAddressBooks.write(new Set(), ["default", "work"]);
    const stored = window.localStorage.getItem("wgw.ui.contacts.viewPrefs") ?? "";
    expect(stored).not.toContain("addressBookColors");
    expect(JSON.parse(stored).collapsedAddressBookIds).toEqual(["default"]);
  });
});
