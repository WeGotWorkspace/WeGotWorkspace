import { Eye } from "lucide-react";
import {
  CollectionSidebarMark,
  CollectionSidebarRow,
} from "@/collection-sidebar/src/collection-sidebar-row";
import {
  canOpenAddressBookSettings,
  contactsAddressBookDisplayName,
  contactsBookViewKey,
  isViewOnlyAddressBook,
  type ContactsAddressBookRow,
} from "@/contacts-core/src/contacts-addressbook-write";

export type ContactsSidebarBookRowsProps = {
  books: ContactsAddressBookRow[];
  view: string;
  editLabel: string;
  viewOnlyLabel: string;
  personalLabel?: string;
  hiddenAddressBookIds: ReadonlySet<string>;
  onToggleVisibility: (bookId: string) => void;
  onSelect: (bookId: string) => void;
  onEdit: (book: ContactsAddressBookRow) => void;
};

/**
 * The address books of one sidebar section, by name only: "Personal" or the Team's
 * name. Address books have no colour. Groups have their own section
 * ({@link ContactsSidebarGroupRows}).
 */
export function ContactsSidebarBookRows({
  books,
  view,
  editLabel,
  viewOnlyLabel,
  personalLabel = "Personal",
  hiddenAddressBookIds,
  onToggleVisibility,
  onSelect,
  onEdit,
}: ContactsSidebarBookRowsProps) {
  return (
    <>
      {books.map((book) => (
        <CollectionSidebarRow
          key={book.id}
          name={contactsAddressBookDisplayName(book, personalLabel)}
          selected={view === contactsBookViewKey(book.id)}
          visible={!hiddenAddressBookIds.has(book.id)}
          onToggleVisibility={() => onToggleVisibility(book.id)}
          onSelect={() => onSelect(book.id)}
          onEdit={canOpenAddressBookSettings(book) ? () => onEdit(book) : undefined}
          editLabel={editLabel}
          badges={
            isViewOnlyAddressBook(book) ? (
              <CollectionSidebarMark label={viewOnlyLabel}>
                <Eye className="size-3.5" aria-hidden />
              </CollectionSidebarMark>
            ) : null
          }
        />
      ))}
    </>
  );
}
