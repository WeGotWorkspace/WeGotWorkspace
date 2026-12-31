import type { KeyboardEvent, KeyboardEventHandler } from "react";
import { FieldLabelRow } from "@/ui/field-label-row";
import { CollectionSelect } from "@/ui/collection-select";
import { contactsAddressBookDisplayName } from "@/contacts-core/src/contacts-addressbook-write";
import { cn } from "@/lib/utils";

/** Closed Radix Select typeahead prefix-matches labels ("Admin" vs "Administrators"). */
export function suppressClosedSelectTypeahead(event: KeyboardEvent<HTMLButtonElement>): void {
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
  }
}

export type ContactsAddressBookSelectBook = {
  id: string;
  name: string;
  isSharee?: boolean;
  isDefault?: boolean;
};

export type ContactsAddressBookSelectProps = {
  id?: string;
  label: string;
  personalLabel?: string;
  books: readonly ContactsAddressBookSelectBook[];
  value: string;
  disabled?: boolean;
  /** Field = labeled dialog row. Toolbar = Notes notebook switcher chrome. */
  variant?: "field" | "toolbar";
  /**
   * `labeled` keeps the Select trigger with visible name. `ghost` is the switcher
   * above the contact's name: the book's name and a chevron, no chrome. Address
   * books have no colour, so there is no swatch trigger and no dot.
   */
  triggerVariant?: "labeled" | "ghost";
  className?: string;
  onValueChange?: (bookId: string) => void;
  onTriggerKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onCloseAutoFocus?: (event: Event) => void;
};

/** Options include the selected id so SelectValue can resolve a name when the book is missing. */
export function booksForAddressBookSelect(
  books: readonly ContactsAddressBookSelectBook[],
  selectedId: string,
): ContactsAddressBookSelectBook[] {
  if (!selectedId || books.some((book) => book.id === selectedId)) {
    return [...books];
  }
  return [...books, { id: selectedId, name: selectedId }];
}

export function ContactsAddressBookSelect({
  id,
  label,
  personalLabel = "Personal",
  books,
  value,
  disabled = false,
  variant = "field",
  triggerVariant = "labeled",
  className,
  onValueChange,
  onTriggerKeyDown,
  onCloseAutoFocus,
}: ContactsAddressBookSelectProps) {
  const options = booksForAddressBookSelect(books, value);
  const toolbar = variant === "toolbar";
  const ghost = triggerVariant === "ghost";
  const selectedBook = options.find((book) => book.id === value);
  const bookName = selectedBook ? contactsAddressBookDisplayName(selectedBook, personalLabel) : "";
  // The ghost trigger is named by the book, so AT hears which book it is.
  const accessibleName = ghost ? bookName.trim() || label : label;

  const select = (
    <CollectionSelect
      items={options.map((book) => ({
        id: book.id,
        name: contactsAddressBookDisplayName(book, personalLabel),
      }))}
      value={value}
      triggerLabel={bookName || label}
      accessibleName={accessibleName}
      triggerVariant={triggerVariant}
      size="sm"
      fitLabeled={toolbar}
      labeledTooltip={false}
      className={cn(
        (toolbar || triggerVariant !== "labeled") && "contacts-address-book-select",
        triggerVariant !== "labeled" && `contacts-address-book-select--${triggerVariant}`,
        className,
      )}
      menuClassName={ghost ? "collection-ghost-select__menu" : undefined}
      id={id}
      disabled={disabled}
      onValueChange={(next) => onValueChange?.(next)}
      onTriggerKeyDown={onTriggerKeyDown}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );

  if (toolbar) return select;

  return (
    <FieldLabelRow label={label} htmlFor={id}>
      {select}
    </FieldLabelRow>
  );
}
