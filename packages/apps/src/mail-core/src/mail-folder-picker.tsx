import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, Folder, Mail } from "lucide-react";
import { CollectionState } from "@/collection-state/src/collection-state";
import { DestinationPickerFrame } from "@/destination-picker/src/destination-picker-frame";
import {
  DestinationPickerNewFolderRow,
  type DestinationPickerNewFolderControl,
} from "@/destination-picker/src/destination-picker-new-folder";
import { adjacentListItem, listItemFocusTarget, listItemIdOf } from "@/hooks/list-item-focus";
import type { MailMailbox } from "@/lib/models/mail-types";
import { cn } from "@/lib/utils";
import { PathBreadcrumb } from "@/path-breadcrumb/src/path-breadcrumb";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import {
  acceptsFolders,
  acceptsMail,
  childMailboxes,
  folderNameError,
  mailboxLabel,
  mailboxPath,
  suggestFolderName,
} from "@/mail-core/src/mail-mailbox-tree";
import "@/mail-core/src/mail-folder-picker.css";

const ROOT = "";

export type MailFolderPickerProps = {
  L: MailUILabels;
  /** The mailboxes of one account. */
  mailboxes: readonly MailMailbox[];
  accountId: string;
  accountName: string;
  /** Where the conversations are now: the picker opens beside it and starts with it chosen. */
  current: MailMailbox;
  /** The chosen folder (null at the top, which is not a place to file mail). */
  onDestinationChange: (mailbox: MailMailbox | null) => void;
  /** Makes a folder in `parentId` (null = at the top); resolves with it, or null when refused. */
  onCreateFolder: (parentId: string | null, name: string) => Promise<MailMailbox | null>;
  onNewFolderChange: (control: DestinationPickerNewFolderControl) => void;
  /** Enter on a chosen folder that cannot be opened. */
  onConfirm?: () => void;
};

/**
 * A folder browser like Drive's move dialog: the path on top, the folders of the level below,
 * open a folder to go into it, and make a new one where you are. Shares the picker frame, the
 * path bar and the new-folder row with Drive.
 */
export function MailFolderPicker({
  L,
  mailboxes,
  accountId,
  accountName,
  current,
  onDestinationChange,
  onCreateFolder,
  onNewFolderChange,
  onConfirm,
}: MailFolderPickerProps) {
  const [browseId, setBrowseId] = useState<string | null>(current.parentId ?? null);
  const [selectedId, setSelectedId] = useState<string | null>(current.id);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const byId = useMemo(
    () => new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox])),
    [mailboxes],
  );
  const here = browseId ? (byId.get(browseId) ?? null) : null;
  const rows = useMemo(
    () => childMailboxes(mailboxes, accountId, browseId, L),
    [mailboxes, accountId, browseId, L],
  );
  const path = useMemo(() => mailboxPath(mailboxes, browseId), [mailboxes, browseId]);

  const select = (mailbox: MailMailbox | null) => {
    setSelectedId(mailbox && acceptsMail(mailbox) ? mailbox.id : null);
  };
  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;
  useEffect(() => onDestinationChange(selected), [selected, onDestinationChange]);

  const open = (mailbox: MailMailbox | null) => {
    setDraft(null);
    setError(null);
    setBrowseId(mailbox?.id ?? null);
    select(mailbox);
    // The new list's first row takes the keys.
    setTimeout(
      () => bodyRef.current?.querySelector<HTMLElement>("[data-list-item-focus]")?.focus(),
      0,
    );
  };

  const canOpen = (mailbox: MailMailbox) => acceptsFolders(mailbox) && mailbox.role !== "drafts";

  // ---- New folder, made where the picker is and chosen once made ----
  const disabledReason = acceptsFolders(here) ? null : L.moveNoNewFolderHere;
  const start = () => {
    if (disabledReason !== null) return;
    setError(null);
    setDraft(suggestFolderName(L.moveNewFolderDefault, rows));
  };
  const cancel = () => {
    setDraft(null);
    setError(null);
  };
  const submit = () => {
    if (draft === null) return;
    const name = draft.trim();
    if (!name) {
      cancel();
      return;
    }
    const problem = folderNameError(name, rows, L);
    if (problem) {
      setError(problem);
      return;
    }
    const parentId = browseId;
    setDraft(null);
    setError(null);
    setCreating(true);
    void onCreateFolder(parentId, name)
      .then((made) => {
        if (made) setSelectedId(made.id);
      })
      .finally(() => setCreating(false));
  };
  const control = useRef(onNewFolderChange);
  control.current = onNewFolderChange;
  useEffect(() => {
    control.current({ disabledReason, active: draft !== null, creating, start });
    // `start` closes over `rows` and the reason, which are in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabledReason, draft !== null, creating, rows]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focusedId = listItemIdOf(event.target);
    if (event.key === "ArrowUp" && event.altKey) {
      event.preventDefault();
      open(here?.parentId ? (byId.get(here.parentId) ?? null) : null);
      return;
    }
    if (!focusedId || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = adjacentListItem(
        event.currentTarget,
        focusedId,
        event.key === "ArrowDown" ? 1 : -1,
      );
      const nextId = next?.getAttribute("data-list-item-id");
      if (!next || !nextId) return;
      listItemFocusTarget(next)?.focus();
      select(byId.get(nextId) ?? null);
      return;
    }
    if (event.key === "Enter") {
      const mailbox = byId.get(focusedId);
      if (!mailbox) return;
      event.preventDefault();
      if (canOpen(mailbox)) open(mailbox);
      else onConfirm?.();
    }
  };

  const crumbs = [
    { label: accountName, path: ROOT },
    ...path.map((mailbox) => ({ label: mailboxLabel(mailbox, L), path: mailbox.id })),
  ];

  return (
    <DestinationPickerFrame
      label={L.moveLocation}
      className="mail-folder-picker"
      bodyRef={bodyRef}
      onBodyKeyDown={onKeyDown}
      breadcrumbs={
        <PathBreadcrumb
          className="destination-picker__breadcrumbs"
          leadingIcon={<Mail className="size-3.5" aria-hidden />}
          items={crumbs}
          currentPath={browseId ?? ROOT}
          onNavigate={(next) => open(next === ROOT ? null : (byId.get(next) ?? null))}
        />
      }
    >
      {draft !== null ? (
        <DestinationPickerNewFolderRow
          nameLabel={L.moveNewFolderName}
          value={draft}
          error={error}
          onChange={(value) => {
            setDraft(value);
            setError(null);
          }}
          onSubmit={submit}
          onCancel={cancel}
        />
      ) : null}
      {rows.length === 0 && draft === null ? (
        <CollectionState icon={<Folder className="size-12" />}>{L.moveEmptyFolder}</CollectionState>
      ) : (
        <ul className="mail-folder-picker__list" role="listbox" aria-label={L.moveLocation}>
          {rows.map((mailbox) => {
            const disabled = !acceptsMail(mailbox);
            const label = mailboxLabel(mailbox, L);
            return (
              <li key={mailbox.id} role="none">
                <div
                  className={cn(
                    "mail-folder-picker__row",
                    mailbox.id === selectedId && "mail-folder-picker__row--selected",
                  )}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={mailbox.id === selectedId}
                    aria-disabled={disabled || undefined}
                    data-list-item-id={mailbox.id}
                    data-list-item-focus=""
                    className="mail-folder-picker__main"
                    onClick={() => !disabled && select(mailbox)}
                    onDoubleClick={() => canOpen(mailbox) && open(mailbox)}
                  >
                    <Folder className="mail-folder-picker__icon size-4" aria-hidden />
                    <span className="mail-folder-picker__name">{label}</span>
                    {mailbox.id === current.id ? (
                      <span className="mail-folder-picker__hint">{L.moveCurrentLocation}</span>
                    ) : null}
                  </button>
                  {canOpen(mailbox) ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      className="mail-folder-picker__open"
                      aria-label={L.openFolder(label)}
                      onClick={() => open(mailbox)}
                    >
                      <ChevronRight className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </DestinationPickerFrame>
  );
}
