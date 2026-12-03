import type { MailMailbox } from "@/lib/models/mail-types";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

/** What a mailbox is called: its role's name for a system mailbox, else the folder's own name. */
export function mailboxLabel(mailbox: MailMailbox, L: Pick<MailUILabels, "mailboxNames">): string {
  return mailbox.role ? L.mailboxNames[mailbox.role] : mailbox.name;
}

const byName = (L: Pick<MailUILabels, "mailboxNames">) => (a: MailMailbox, b: MailMailbox) =>
  mailboxLabel(a, L).localeCompare(mailboxLabel(b, L), undefined, { sensitivity: "base" });

/** The system mailboxes first, in the order given; folders of your own A to Z. */
export function childMailboxes(
  mailboxes: readonly MailMailbox[],
  accountId: string,
  parentId: string | null,
  L: Pick<MailUILabels, "mailboxNames">,
): MailMailbox[] {
  const children = mailboxes.filter(
    (mailbox) => mailbox.accountId === accountId && (mailbox.parentId ?? null) === parentId,
  );
  return [
    ...children.filter((mailbox) => mailbox.role !== null),
    ...children.filter((mailbox) => mailbox.role === null).sort(byName(L)),
  ];
}

/** Every mailbox of an account in tree order, with how deep it sits. */
export function mailboxTree(
  mailboxes: readonly MailMailbox[],
  accountId: string,
  L: Pick<MailUILabels, "mailboxNames">,
): Array<{ mailbox: MailMailbox; depth: number }> {
  const walk = (
    parentId: string | null,
    depth: number,
  ): Array<{ mailbox: MailMailbox; depth: number }> =>
    childMailboxes(mailboxes, accountId, parentId, L).flatMap((mailbox) => [
      { mailbox, depth },
      ...walk(mailbox.id, depth + 1),
    ]);
  return walk(null, 0);
}

/** The chain from the top down to a mailbox (itself last). */
export function mailboxPath(mailboxes: readonly MailMailbox[], id: string | null): MailMailbox[] {
  const path: MailMailbox[] = [];
  let current = id ? mailboxes.find((mailbox) => mailbox.id === id) : undefined;
  while (current && path.length < 32) {
    path.unshift(current);
    const parentId: string | null = current.parentId ?? null;
    current = parentId ? mailboxes.find((mailbox) => mailbox.id === parentId) : undefined;
  }
  return path;
}

/** Mail can be filed in, and folders made in, every mailbox but Drafts, Spam and Trash. */
export function acceptsFolders(mailbox: MailMailbox | null): boolean {
  return (
    mailbox === null ||
    (mailbox.role !== "drafts" && mailbox.role !== "spam" && mailbox.role !== "trash")
  );
}

/** Mail cannot be moved into Drafts (those are messages being written). */
export function acceptsMail(mailbox: MailMailbox): boolean {
  return mailbox.role !== "drafts";
}

/** A free "New folder", "New folder 2", … among the folders already in the same place. */
export function suggestFolderName(base: string, siblings: readonly MailMailbox[]): string {
  const taken = new Set(siblings.map((mailbox) => mailbox.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let index = 2;
  while (taken.has(`${base} ${index}`.toLowerCase())) index += 1;
  return `${base} ${index}`;
}

/** Why a typed folder name cannot be used, or null when it can (an empty name is "not named yet"). */
export function folderNameError(
  name: string,
  siblings: readonly MailMailbox[],
  L: Pick<MailUILabels, "folderNameExists" | "folderNameInvalid" | "mailboxNames">,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (trimmed.includes("/") || trimmed === "." || trimmed === "..") return L.folderNameInvalid;
  const lower = trimmed.toLowerCase();
  if (siblings.some((mailbox) => mailboxLabel(mailbox, L).toLowerCase() === lower)) {
    return L.folderNameExists(trimmed);
  }
  return null;
}
