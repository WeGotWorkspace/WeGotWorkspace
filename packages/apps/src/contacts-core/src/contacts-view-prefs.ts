import { createViewPrefsStore, viewPrefsField } from "@/lib/view-prefs-store";

export const CONTACTS_VIEW_PREFS_STORAGE_KEY = "wgw.ui.contacts.viewPrefs";

export type ContactsViewPrefs = {
  hiddenAddressBookIds?: string[];
  knownAddressBookIds?: string[];
  /** Books whose sidebar groups are folded. Missing / empty = all expanded. */
  collapsedAddressBookIds?: string[];
};

/**
 * Address books have no colour (2026-12-27: a book is the Team's or yours and shows
 * by name only). An older `addressBookColors` key is dropped on read and is gone
 * from storage after the next write.
 */
export const contactsViewPrefs = createViewPrefsStore<ContactsViewPrefs>(
  CONTACTS_VIEW_PREFS_STORAGE_KEY,
  {
    hiddenAddressBookIds: viewPrefsField.idList,
    knownAddressBookIds: viewPrefsField.idList,
    collapsedAddressBookIds: viewPrefsField.idList,
  },
);

export const contactsHiddenAddressBooks = contactsViewPrefs.hiddenCollection(
  "hiddenAddressBookIds",
  "knownAddressBookIds",
);
