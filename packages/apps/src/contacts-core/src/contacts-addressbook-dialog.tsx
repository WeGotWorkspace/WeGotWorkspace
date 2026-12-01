import { DialogDangerButton } from "@/ui/dialog-danger-button";
import { useState, type ReactNode } from "react";
import { Button } from "@/button/src/button";
import { Input } from "@/ui/input";
import { FieldLabelRow } from "@/ui/field-label-row";
import { SwatchColorPicker } from "@/ui/swatch-color-picker";
import { ColorSwatchTrigger } from "@/ui/color-swatch-trigger";
import { NAME_COLOR_ROW_INPUT_CLASS, NameColorRow } from "@/ui/name-color-row";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import {
  ContactsAppleContactsSection,
  contactsAppleContactsLabelsFrom,
  type ContactsAppleContactsLabels,
} from "@/contacts-core/src/contacts-apple-contacts-dialog";
import {
  isTeamAddressBookId,
  type ContactsAppleContactsSource,
} from "@/contacts-core/src/contacts-apple-contacts";
import { CollectionShareSection } from "@/share-ui/collection-share-section";
import type { CollectionSharePrincipal, CollectionShareWith } from "@/lib/sharing/collection-share";
import {
  ADDRESS_BOOK_DOT_COLORS,
  addressBookDotColor,
} from "@/contacts-core/src/contacts-addressbook-color";
import {
  contactsAddressBookDisplayName,
  type ContactsAddressBookDialogState,
} from "@/contacts-core/src/contacts-addressbook-write";
import type { ContactsUILabels } from "@/contacts-core/src/contacts-labels";
import { persistAddressBookColor } from "@/contacts-core/src/contacts-view-prefs";
import { useAddressBookColorOverrides } from "@/contacts-core/src/use-contacts-addressbook-colors";
import { AutosaveStatusProvider, AutosaveStatusTag, useTrackAutosave } from "@/ui/autosave-status";
import "@/share-ui/share-ui.css";
import { NO_AUTOFILL } from "@/ui/no-autofill";

export type { ContactsAddressBookDialogState };

export type ContactsAddressBookDialogShare = {
  knownPrincipals?: readonly CollectionSharePrincipal[];
  online?: boolean;
  /** The viewer is in no Team (#1924). */
  noTeam?: boolean;
  onSearchPrincipals: (query: string) => Promise<CollectionSharePrincipal[]>;
  onPatchShareWith: (bookId: string, shareWith: CollectionShareWith) => Promise<void>;
};

export type ContactsAddressBookDialogLabels = Pick<
  ContactsUILabels,
  | "addressBookSettingsTitle"
  | "personalAddressBook"
  | "addressBookNameLabel"
  | "addressBookColorLabel"
  | "addressBookDialogDone"
  | "cancel"
  | "shareAddressBookTitle"
  | "shareAddressBookHint"
  | "shareAddressBookPlaceholder"
  | "shareAddressBookEmpty"
  | "shareAddressBookOffline"
  | "removeAddressBookShareTitle"
  | "removeAddressBookShareConfirm"
  | "removeSharedAddressBook"
  | "removeSharedAddressBookConfirmTitle"
  | "removeSharedAddressBookConfirmDescription"
> &
  ContactsAppleContactsLabels;

export function contactsAddressBookDialogLabelsFrom(
  labels: ContactsUILabels,
): ContactsAddressBookDialogLabels {
  return {
    ...contactsAppleContactsLabelsFrom(labels),
    addressBookSettingsTitle: labels.addressBookSettingsTitle,
    personalAddressBook: labels.personalAddressBook,
    addressBookNameLabel: labels.addressBookNameLabel,
    addressBookColorLabel: labels.addressBookColorLabel,
    addressBookDialogDone: labels.addressBookDialogDone,
    cancel: labels.cancel,
    shareAddressBookTitle: labels.shareAddressBookTitle,
    shareAddressBookHint: labels.shareAddressBookHint,
    shareAddressBookPlaceholder: labels.shareAddressBookPlaceholder,
    shareAddressBookEmpty: labels.shareAddressBookEmpty,
    shareAddressBookOffline: labels.shareAddressBookOffline,
    removeAddressBookShareTitle: labels.removeAddressBookShareTitle,
    removeAddressBookShareConfirm: labels.removeAddressBookShareConfirm,
    removeSharedAddressBook: labels.removeSharedAddressBook,
    removeSharedAddressBookConfirmTitle: labels.removeSharedAddressBookConfirmTitle,
    removeSharedAddressBookConfirmDescription: labels.removeSharedAddressBookConfirmDescription,
  };
}

/** Hands the dialog's saves a tracker that reports to the header's status tag. */
function Tracked({
  children,
}: {
  children: (track: ReturnType<typeof useTrackAutosave>) => ReactNode;
}) {
  return <>{children(useTrackAutosave())}</>;
}

type ContactsAddressBookDialogProps = {
  dialog: ContactsAddressBookDialogState;
  labels: ContactsAddressBookDialogLabels;
  onClose: () => void;
  share?: ContactsAddressBookDialogShare;
  /** Offers "Add to Apple Contacts" on a Team address book (#2511). */
  appleContacts?: ContactsAppleContactsSource;
  onRemoveShared?: () => void;
  contentClassName?: string;
};

export function ContactsAddressBookDialog({
  dialog,
  labels,
  onClose,
  share,
  appleContacts,
  onRemoveShared,
  contentClassName = "contacts-dialog-surface",
}: ContactsAddressBookDialogProps) {
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const colorOverrides = useAddressBookColorOverrides();
  const open = dialog !== null;
  const showShare = Boolean(dialog?.mayShare) && Boolean(share);
  const showAppleContacts = Boolean(dialog && appleContacts && isTeamAddressBookId(dialog.bookId));
  const canRemoveShared = Boolean(dialog?.isSharee) && Boolean(onRemoveShared);
  const selectedColor = dialog
    ? addressBookDotColor({ id: dialog.bookId }, colorOverrides)
    : ADDRESS_BOOK_DOT_COLORS[0];

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            setConfirmRemoveOpen(false);
            onClose();
          }
        }}
      >
        <DialogContent className={contentClassName} aria-describedby={undefined}>
          {/* Share changes and the colour pick report here: the header shows Saving / Saved. */}
          <AutosaveStatusProvider>
            <DialogHeader end={<AutosaveStatusTag />}>
              <DialogTitle>{labels.addressBookSettingsTitle}</DialogTitle>
            </DialogHeader>
            <Tracked>
              {(track) =>
                dialog ? (
                  <>
                    <FieldLabelRow
                      layout="inline"
                      fill
                      label={labels.addressBookNameLabel}
                      htmlFor="contacts-addressbook-name"
                      readOnly
                    >
                      <NameColorRow>
                        <Input
                          id="contacts-addressbook-name"
                          {...NO_AUTOFILL}
                          className={NAME_COLOR_ROW_INPUT_CLASS}
                          value={contactsAddressBookDisplayName(
                            {
                              id: dialog.bookId,
                              name: dialog.name,
                              isSharee: dialog.isSharee,
                              isDefault: dialog.bookId === "default",
                            },
                            labels.personalAddressBook,
                          )}
                          readOnly
                        />
                        <SwatchColorPicker
                          value={selectedColor}
                          onChange={(color) =>
                            void track(() => persistAddressBookColor(dialog.bookId, color))
                          }
                          colorLabel={labels.addressBookColorLabel}
                          swatches={ADDRESS_BOOK_DOT_COLORS}
                        >
                          <ColorSwatchTrigger
                            color={selectedColor}
                            label={labels.addressBookColorLabel}
                            aria-haspopup="dialog"
                          />
                        </SwatchColorPicker>
                      </NameColorRow>
                    </FieldLabelRow>

                    {showShare && share ? (
                      <CollectionShareSection
                        collectionId={dialog.bookId}
                        shareWith={dialog.shareWith}
                        knownPrincipals={share.knownPrincipals}
                        online={share.online}
                        noTeam={share.noTeam}
                        dialogClassName={contentClassName}
                        copy={{
                          title: labels.shareAddressBookTitle,
                          hint: labels.shareAddressBookHint,
                          placeholder: labels.shareAddressBookPlaceholder,
                          empty: labels.shareAddressBookEmpty,
                          offline: labels.shareAddressBookOffline,
                          removeTitle: labels.removeAddressBookShareTitle,
                          removeConfirm: labels.removeAddressBookShareConfirm,
                        }}
                        onSearchPrincipals={share.onSearchPrincipals}
                        onPatchShareWith={(bookId, shareWith) =>
                          track(() => share.onPatchShareWith(bookId, shareWith))
                        }
                      />
                    ) : null}

                    {showAppleContacts && dialog && appleContacts ? (
                      <ContactsAppleContactsSection
                        book={{ id: dialog.bookId, name: dialog.name }}
                        source={appleContacts}
                        labels={labels}
                        contentClassName={contentClassName}
                      />
                    ) : null}

                    <DialogFooter
                      start={
                        canRemoveShared ? (
                          <DialogDangerButton
                            label={labels.removeSharedAddressBook}
                            onClick={() => setConfirmRemoveOpen(true)}
                          />
                        ) : null
                      }
                    >
                      <Button type="button" onClick={onClose}>
                        {labels.addressBookDialogDone}
                      </Button>
                    </DialogFooter>
                  </>
                ) : null
              }
            </Tracked>
          </AutosaveStatusProvider>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmRemoveOpen} onOpenChange={setConfirmRemoveOpen}>
        <AlertDialogContent className={contentClassName}>
          <AlertDialogHeader>
            <AlertDialogTitle>{labels.removeSharedAddressBookConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {labels.removeSharedAddressBookConfirmDescription}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmRemoveOpen(false);
                onRemoveShared?.();
              }}
            >
              {labels.removeSharedAddressBook}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
