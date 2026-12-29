import type { MailFolderRole } from "@/lib/api/wgw/mail-folder-roles";

export const mailFolderLabels = {
  menuItem: "Folders…",
  title: (account: string) => `Folders: ${account}`,
  description:
    "Which folder of this mailbox is used for sent mail, drafts, deleted mail, spam and the archive. Your mail server usually says so itself; change it here when it guesses wrong.",
  roles: {
    sent: "Sent",
    drafts: "Drafts",
    trash: "Trash",
    junk: "Spam",
    archive: "Archive",
  } satisfies Record<MailFolderRole, string>,
  none: "No folder",
  create: (name: string) => `Create folder “${name}”`,
  loading: "Loading folders…",
  loadError: "The folders could not be loaded.",
  retry: "Try again",
  saveError: "The folder could not be changed.",
  done: "Done",
} as const;
