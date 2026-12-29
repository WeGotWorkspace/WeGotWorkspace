import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MailMailbox, MailThread, MailUIData } from "@/lib/models/mail-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import { useMailShell } from "@/mail-core/src/use-mail-shell";
import { MAIL_VIEW_ALL_INBOXES, MAIL_VIEW_UNREAD } from "@/mail-core/src/mail-views";

const mailboxes = [
  { id: "me:inbox", accountId: "me", name: "Inbox", role: "inbox" },
] as MailMailbox[];
const thread = (id: string, unread: boolean): MailThread =>
  ({
    id,
    accountId: "me",
    mailboxId: "me:inbox",
    subject: id,
    messages: [{ id: `${id}-m`, unread, date: "2026-12-20T10:00:00Z", body: [], attachments: [] }],
    starred: false,
    tags: [],
    snoozedUntil: null,
  }) as unknown as MailThread;
const data = {
  accounts: [],
  mailboxes,
  threads: [thread("a", true), thread("b", true)],
} as unknown as MailUIData;
const session = { user: { email: "me@example.test" } } as unknown as WorkspaceSession;

describe("useMailShell Unread view", () => {
  it("keeps a thread read during the visit listed until the view is left", () => {
    const now = new Date("2026-12-24T12:00:00Z");
    const { result } = renderHook(() =>
      useMailShell({ data, session, now, initialView: MAIL_VIEW_UNREAD }),
    );
    const listed = () => result.current.visibleThreads.map((t) => t.id).sort();
    expect(listed()).toEqual(["a", "b"]);

    act(() => {
      result.current.setThreads((prev) =>
        prev.map((t) =>
          t.id === "a" ? { ...t, messages: t.messages.map((m) => ({ ...m, unread: false })) } : t,
        ),
      );
    });
    expect(listed()).toEqual(["a", "b"]);

    act(() => result.current.setView(MAIL_VIEW_ALL_INBOXES));
    act(() => result.current.setView(MAIL_VIEW_UNREAD));
    expect(listed()).toEqual(["b"]);
  });

  it("keeps a read thread listed when Unread is selected again while open", () => {
    const now = new Date("2026-12-24T12:00:00Z");
    const { result } = renderHook(() =>
      useMailShell({ data, session, now, initialView: MAIL_VIEW_UNREAD }),
    );
    const listed = () => result.current.visibleThreads.map((t) => t.id).sort();
    act(() => {
      result.current.setThreads((prev) =>
        prev.map((t) =>
          t.id === "a" ? { ...t, messages: t.messages.map((m) => ({ ...m, unread: false })) } : t,
        ),
      );
    });
    act(() => result.current.setView(MAIL_VIEW_UNREAD));
    expect(listed()).toEqual(["a", "b"]);
  });

  it("drops a read thread from Unread once it moves to another mailbox", () => {
    const now = new Date("2026-12-24T12:00:00Z");
    const { result } = renderHook(() =>
      useMailShell({ data, session, now, initialView: MAIL_VIEW_UNREAD }),
    );
    const listed = () => result.current.visibleThreads.map((t) => t.id).sort();
    act(() => {
      result.current.setThreads((prev) =>
        prev.map((t) =>
          t.id === "a" ? { ...t, messages: t.messages.map((m) => ({ ...m, unread: false })) } : t,
        ),
      );
    });
    expect(listed()).toEqual(["a", "b"]);
    act(() => {
      result.current.setThreads((prev) =>
        prev.map((t) => (t.id === "a" ? { ...t, mailboxId: "me:archive" } : t)),
      );
    });
    expect(listed()).toEqual(["b"]);
  });

  it("keeps a thread listed that moved while unread and is then read", () => {
    const now = new Date("2026-12-24T12:00:00Z");
    const moveData = {
      ...data,
      mailboxes: [
        ...mailboxes,
        { id: "me:other", accountId: "me", name: "Other", role: "inbox" },
      ] as MailMailbox[],
    } as unknown as MailUIData;
    const { result } = renderHook(() =>
      useMailShell({ data: moveData, session, now, initialView: MAIL_VIEW_UNREAD }),
    );
    const listed = () => result.current.visibleThreads.map((t) => t.id).sort();
    act(() => {
      result.current.setThreads((prev) =>
        prev.map((t) => (t.id === "a" ? { ...t, mailboxId: "me:other" } : t)),
      );
    });
    expect(listed()).toEqual(["a", "b"]);
    act(() => {
      result.current.setThreads((prev) =>
        prev.map((t) =>
          t.id === "a" ? { ...t, messages: t.messages.map((m) => ({ ...m, unread: false })) } : t,
        ),
      );
    });
    expect(listed()).toEqual(["a", "b"]);
    act(() => {
      result.current.setThreads((prev) =>
        prev.map((t) => (t.id === "a" ? { ...t, mailboxId: "me:inbox" } : t)),
      );
    });
    expect(listed()).toEqual(["b"]);
  });
});
