import { useEffect, useMemo } from "react";
import { useHiddenCollectionIds } from "@/collection-sidebar/src/use-hidden-collection-ids";
import { contactsHiddenAddressBooks } from "@/contacts-core/src/contacts-view-prefs";
import {
  addressBooksHiddenByProject,
  teamAddressBookId,
  useAddressBooksHiddenByProject,
} from "@/lib/projects/address-book-scope";

export { addressBooksHiddenByProject, teamAddressBookId };

/** The view to show instead: "all" when `view` is a `book:{id}` the Project filter hides. */
export function viewAfterProjectFilter(
  view: string,
  projectHidden: ReadonlySet<string>,
  groupBookId?: string,
): string {
  const bookId = view.startsWith("book:") ? view.slice("book:".length) : groupBookId;
  return bookId !== undefined && projectHidden.has(bookId) ? "all" : view;
}

/** The address books the Project filter currently hides. */
export const useContactsProjectHiddenIds = useAddressBooksHiddenByProject;

/**
 * Address books the list leaves out: the device-local hidden set (same localStorage
 * algorithm as Notes/Tasks/Calendar) plus those the Project filter hides.
 */
export function useContactsHiddenIds(books: ReadonlyArray<{ id: string }>) {
  const { hiddenIds, setHiddenIds } = useHiddenCollectionIds(books, contactsHiddenAddressBooks);
  const projectHiddenAddressBookIds = useContactsProjectHiddenIds(books);
  const hiddenAddressBookIds = useMemo(
    () =>
      projectHiddenAddressBookIds.size === 0
        ? hiddenIds
        : new Set([...hiddenIds, ...projectHiddenAddressBookIds]),
    [hiddenIds, projectHiddenAddressBookIds],
  );
  return { hiddenAddressBookIds, setHiddenAddressBookIds: setHiddenIds };
}

/** The hidden set only narrows "all", so leave a book or group view the Project filter hides. */
export function useLeaveProjectHiddenView(
  view: string,
  projectHidden: ReadonlySet<string>,
  groupBookId: string | undefined,
  selectView: (view: string) => void,
): void {
  const hiddenOpen = viewAfterProjectFilter(view, projectHidden, groupBookId) !== view;
  useEffect(() => {
    if (hiddenOpen) selectView("all");
  }, [hiddenOpen, selectView]);
}
