import type { TagSidebarEntry } from "@/tag/src/tag-sidebar-section";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  Archive,
  Clock,
  FileText,
  Folder,
  Inbox,
  Mail,
  OctagonAlert,
  Send,
  Star,
  Trash2,
} from "lucide-react";
import type { ListDropZoneProps } from "@/hooks/use-sidebar-list-drag";
import type {
  MailAccount,
  MailMailbox,
  MailMailboxRole,
  MailThread,
} from "@/lib/models/mail-types";
import type { MenuItemProps } from "@/menu-item/src/menu-item";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { acceptsMail, mailboxLabel, mailboxTree } from "@/mail-core/src/mail-mailbox-tree";
import { mailSidebarAccounts } from "@/mail-core/src/mail-sidebar-accounts";
import {
  MAIL_VIEW_ALL_INBOXES,
  MAIL_VIEW_SNOOZED,
  MAIL_VIEW_STARRED,
  MAIL_VIEW_UNREAD,
  roleView,
  tagView,
  mailboxView,
  viewBadgeCount,
} from "@/mail-core/src/mail-views";

const ROLE_ICONS: Record<MailMailboxRole, ReactNode> = {
  inbox: <Inbox className="size-3.5" aria-hidden />,
  drafts: <FileText className="size-3.5" aria-hidden />,
  sent: <Send className="size-3.5" aria-hidden />,
  archive: <Archive className="size-3.5" aria-hidden />,
  spam: <OctagonAlert className="size-3.5" aria-hidden />,
  trash: <Trash2 className="size-3.5" aria-hidden />,
};

const MAIL_ICON = <Mail className="size-3.5" aria-hidden />;
const STAR_ICON = <Star className="size-3.5" aria-hidden />;
const CLOCK_ICON = <Clock className="size-3.5" aria-hidden />;
const FOLDER_ICON = <Folder className="size-3.5" aria-hidden />;

export type MailSidebarAccountSection = {
  account: MailAccount;
  items: MenuItemProps[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
};

type UseMailSidebarModelArgs = {
  L: MailUILabels;
  accounts: readonly MailAccount[];
  mailboxes: readonly MailMailbox[];
  tags: readonly string[];
  threads: readonly MailThread[];
  view: string;
  now: Date;
  selectView: (view: string) => void;
  /** Drop target props for a row that accepts dragged conversations. */
  dropZoneProps: (target: string, onCommit: (ids: string[]) => void) => ListDropZoneProps;
  moveToMailbox: (ids: string[], mailbox: MailMailbox) => void;
  /** Runs after a row is chosen (closes the mobile sidebar). */
  onChosen?: () => void;
};

/** The sidebar rows: unified views, the personal mailbox, one section per Team mailbox, and tags. */
export function useMailSidebarModel({
  L,
  accounts,
  mailboxes,
  tags,
  threads,
  view,
  now,
  selectView,
  dropZoneProps,
  moveToMailbox,
  onChosen,
}: UseMailSidebarModelArgs) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const nowKey = now.getTime();

  // The counts follow the mail, not the open view: choosing a row does not count them again.
  const badges = useMemo(() => {
    const at = new Date(nowKey);
    const counts = new Map<string, number | undefined>();
    return (target: string) => {
      if (!counts.has(target)) {
        const count = viewBadgeCount(threads, mailboxes, target, at);
        counts.set(target, count > 0 ? count : undefined);
      }
      return counts.get(target);
    };
  }, [threads, mailboxes, nowKey]);

  return useMemo(() => {
    const choose = (next: string) => () => {
      selectView(next);
      onChosen?.();
    };
    const badge = badges;
    const row = (
      target: string,
      label: string,
      icon: ReactNode,
      withBadge = true,
    ): MenuItemProps => ({
      label,
      icon,
      selected: view === target,
      badge: withBadge ? badge(target) : undefined,
      onClick: choose(target),
    });

    // Views across every mailbox; each mailbox's own folders stay in its section below.
    const primaryItems: MenuItemProps[] = [
      row(MAIL_VIEW_UNREAD, L.viewUnread, MAIL_ICON),
      row(MAIL_VIEW_ALL_INBOXES, L.viewAllInboxes, ROLE_ICONS.inbox),
      row(roleView("drafts"), L.viewAllDrafts, ROLE_ICONS.drafts),
      row(roleView("sent"), L.viewAllSent, ROLE_ICONS.sent),
      row(roleView("archive"), L.viewAllArchive, ROLE_ICONS.archive),
      row(MAIL_VIEW_STARRED, L.viewStarred, STAR_ICON, false),
      row(MAIL_VIEW_SNOOZED, L.viewSnoozed, CLOCK_ICON, false),
      row(roleView("spam"), L.viewAllSpam, ROLE_ICONS.spam),
      row(roleView("trash"), L.viewAllTrash, ROLE_ICONS.trash),
    ];

    const accountSections: MailSidebarAccountSection[] = mailSidebarAccounts(accounts).map(
      (account) => ({
        account,
        collapsed: collapsed.has(account.id),
        onToggleCollapsed: () =>
          setCollapsed((prev) => {
            const next = new Set(prev);
            if (next.has(account.id)) next.delete(account.id);
            else next.add(account.id);
            return next;
          }),
        items: mailboxTree(mailboxes, account.id, L).map(({ mailbox, depth }) => {
          const target = mailboxView(mailbox.id);
          const drop = acceptsMail(mailbox)
            ? dropZoneProps(`mb:${mailbox.id}`, (ids) => moveToMailbox(ids, mailbox))
            : undefined;
          return {
            ...row(
              target,
              mailboxLabel(mailbox, L),
              mailbox.role ? ROLE_ICONS[mailbox.role] : FOLDER_ICON,
            ),
            ...(depth > 0
              ? {
                  className: "mail-sidebar-folder",
                  style: { "--mail-folder-depth": depth } as CSSProperties,
                }
              : {}),
            ...(drop ?? {}),
          };
        }),
      }),
    );

    const tagEntries: TagSidebarEntry[] = tags.map((tag) => ({
      tag,
      selected: view === tagView(tag),
      onSelect: choose(tagView(tag)),
    }));

    return { primaryItems, accountSections, tagEntries };
  }, [
    L,
    accounts,
    mailboxes,
    tags,
    badges,
    view,
    collapsed,
    selectView,
    dropZoneProps,
    moveToMailbox,
    onChosen,
  ]);
}
