import { describe, expect, it } from "vitest";
import type { MailMailbox, MailMailboxRole, MailThread } from "@/lib/models/mail-types";
import {
  isUnifiedView,
  MAIL_VIEW_ALL_INBOXES,
  MAIL_VIEW_SNOOZED,
  MAIL_VIEW_UNREAD,
  mailboxView,
  roleView,
  threadsForView,
  viewBadgeCount,
  viewRole,
  viewTitle,
} from "@/mail-core/src/mail-views";

const now = new Date("2026-12-24T12:00:00Z");
const roles: MailMailboxRole[] = ["inbox", "drafts", "sent", "spam", "trash", "archive"];
const mailboxes: MailMailbox[] = ["me", "team"].flatMap((accountId) =>
  roles.map((role) => ({ id: `${accountId}:${role}`, accountId, name: role, role }) as MailMailbox),
);
const thread = (
  id: string,
  mailboxId: string,
  unread: boolean,
  snoozedUntil: string | null = null,
): MailThread =>
  ({
    id,
    accountId: mailboxId.split(":")[0],
    mailboxId,
    subject: id,
    messages: [{ id: `${id}-m`, unread, date: "2026-12-20T10:00:00Z", body: [], attachments: [] }],
    starred: false,
    tags: [],
    snoozedUntil,
  }) as unknown as MailThread;

const threads = [
  thread("me-in-unread", "me:inbox", true),
  thread("me-in-read", "me:inbox", false),
  thread("team-in-unread", "team:inbox", true),
  thread("me-archive-unread", "me:archive", true),
  thread("me-snoozed-unread", "me:inbox", true, "2026-12-25T08:00:00Z"),
  thread("me-spam-unread", "me:spam", true),
  thread("team-trash-unread", "team:trash", true),
  thread("me-sent", "me:sent", false),
  thread("team-sent", "team:sent", false),
  thread("me-draft", "me:drafts", false),
  thread("team-draft", "team:drafts", false),
];
const ids = (view: string) =>
  threadsForView(threads, mailboxes, view, now)
    .map((item) => item.id)
    .sort();

describe("views across every mailbox", () => {
  it("Snoozed lists a conversation once: its Sent part with your reply is already in the Inbox row", () => {
    const until = "2026-12-25T08:00:00Z";
    const inbox = thread("plan-in", "me:inbox", false, until);
    const reply = { ...inbox.messages[0], id: "plan-reply" };
    inbox.messages.push(reply);
    const sent = { ...thread("plan-sent", "me:sent", false, until), messages: [reply] };
    const onlySent = thread("waiting-sent", "me:sent", false, until);
    const listed = threadsForView([inbox, sent, onlySent], mailboxes, MAIL_VIEW_SNOOZED, now);
    expect(listed.map((item) => item.id).sort()).toEqual(["plan-in", "waiting-sent"]);
  });

  it("Unread lists unread mail of every mailbox, but not Spam, Trash or snoozed mail", () => {
    expect(ids(MAIL_VIEW_UNREAD)).toEqual(["me-archive-unread", "me-in-unread", "team-in-unread"]);
    expect(viewBadgeCount(threads, mailboxes, MAIL_VIEW_UNREAD, now)).toBe(3);
  });

  it("All sent, All drafts, All spam and All trash join that folder of every mailbox", () => {
    expect(ids(roleView("sent"))).toEqual(["me-sent", "team-sent"]);
    expect(ids(roleView("drafts"))).toEqual(["me-draft", "team-draft"]);
    expect(ids(roleView("spam"))).toEqual(["me-spam-unread"]);
    expect(ids(roleView("trash"))).toEqual(["team-trash-unread"]);
  });

  it("counts like the folders they join: drafts all, spam unread, sent and trash none", () => {
    expect(viewBadgeCount(threads, mailboxes, roleView("drafts"), now)).toBe(2);
    expect(viewBadgeCount(threads, mailboxes, roleView("spam"), now)).toBe(1);
    expect(viewBadgeCount(threads, mailboxes, roleView("sent"), now)).toBe(0);
    expect(viewBadgeCount(threads, mailboxes, roleView("trash"), now)).toBe(0);
  });

  it("knows its views, titles and which views list several mailboxes", () => {
    expect(viewRole("all:sent")).toBe("sent");
    expect(viewRole("all:inbox")).toBeNull();
    expect(viewRole("all:nope")).toBeNull();
    for (const view of [MAIL_VIEW_UNREAD, MAIL_VIEW_ALL_INBOXES, roleView("trash")]) {
      expect(isUnifiedView(view)).toBe(true);
    }
    expect(isUnifiedView(mailboxView("me:inbox"))).toBe(false);
    const titles = {
      allInboxes: "All inboxes",
      starred: "Starred",
      snoozed: "Snoozed",
      unread: "Unread",
      roles: {
        drafts: "All drafts",
        sent: "All sent",
        archive: "All archived",
        spam: "All spam",
        trash: "All trash",
      },
    };
    const data = { accounts: [], mailboxes };
    expect(viewTitle(MAIL_VIEW_UNREAD, data, titles)).toBe("Unread");
    expect(viewTitle(roleView("spam"), data, titles)).toBe("All spam");
  });
});
