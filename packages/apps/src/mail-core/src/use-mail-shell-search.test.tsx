import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailThread, MailUIData } from "@/lib/models/mail-types";
import { MAIL_SERVER_SEARCH_DELAY_MS } from "@/mail-core/src/use-mail-server-search";
import { useMailShell } from "@/mail-core/src/use-mail-shell";

function thread(
  id: string,
  mailboxId: string,
  subject: string,
  body: string,
  date: string,
): MailThread {
  return {
    id,
    accountId: "me",
    mailboxId,
    subject,
    messages: [
      {
        id: `${id}-m`,
        from: { name: "Carol", email: "carol@example.test" },
        to: [{ name: "Me", email: "me@example.test" }],
        cc: [],
        date,
        body: [body],
        attachments: [],
        unread: false,
      },
    ],
    starred: false,
    tags: [],
    snoozedUntil: null,
  };
}

const DATA: MailUIData = {
  accounts: [{ id: "me", kind: "personal", name: "Me", address: "me@example.test" }],
  mailboxes: [
    { id: "me:inbox", accountId: "me", role: "inbox", name: "Inbox", parentId: null },
    { id: "me:trash", accountId: "me", role: "trash", name: "Trash", parentId: null },
  ],
  threads: [
    thread("local", "me:inbox", "Quokka sightings", "Seen one.", "2026-12-20T10:00:00Z"),
    // The word is deep in the body: this device only holds the preview.
    thread("deep", "me:inbox", "Old minutes", "Filler.", "2019-03-01T10:00:00Z"),
    thread("binned", "me:trash", "Thrown away", "Filler.", "2026-12-21T10:00:00Z"),
    thread("other", "me:inbox", "Lunch", "Pizza.", "2026-12-22T10:00:00Z"),
  ],
} as MailUIData;

describe("useMailShell search", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows what this device finds at once, then what the server found too, newest first", async () => {
    const searchMail = vi.fn(async () => ({
      threadIds: ["deep", "binned"],
      cursor: null,
      incomplete: false,
      offline: false,
    }));
    const { result } = renderHook(() =>
      useMailShell({
        data: DATA,
        session: { user: { displayName: "Me", email: "me@example.test", username: "me" } },
        operations: { searchMail },
      }),
    );
    act(() => result.current.setSearchQuery("quokka"));
    expect(result.current.visibleThreads.map((row) => row.id)).toEqual(["local"]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAIL_SERVER_SEARCH_DELAY_MS);
    });
    // Trash stays out of a search, even when the server names it.
    expect(result.current.visibleThreads.map((row) => row.id)).toEqual(["local", "deep"]);
    expect(searchMail).toHaveBeenCalledTimes(1);
  });
});
