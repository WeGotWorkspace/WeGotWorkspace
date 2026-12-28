import { describe, expect, it } from "vitest";
import type { MailThread } from "@/lib/models/mail-types";
import { threadPreview, withLoadedBodies } from "@/mail-core/src/mail-thread-utils";

function withBody(body: string[]): MailThread {
  return { messages: [{ body }] } as unknown as MailThread;
}

describe("threadPreview", () => {
  it("drops plain-text rules before the first words", () => {
    expect(threadPreview(withBody(["**************** Daily update  for you"]))).toBe(
      "Daily update for you",
    );
  });

  it("skips a line that is only a rule", () => {
    expect(threadPreview(withBody(["", "=========", "----", "Hello there"]))).toBe("Hello there");
  });

  it("keeps ordinary punctuation and short runs", () => {
    expect(threadPreview(withBody(["Price -- 5 * 3 = 15"]))).toBe("Price -- 5 * 3 = 15");
  });
});

describe("threadPreview with the server's preview", () => {
  it("reads the same once the body has loaded: the preview, not the body's first line", () => {
    const opened = {
      messages: [
        { body: ["Field Notes weekly", "This week: inboxes"], preview: "This week: inboxes" },
      ],
    } as unknown as MailThread;
    expect(threadPreview(opened)).toBe("This week: inboxes");
  });

  it("falls back to the body when the server sent no preview", () => {
    const local = { messages: [{ body: ["Hello"], preview: "  " }] } as unknown as MailThread;
    expect(threadPreview(local)).toBe("Hello");
  });
});

describe("withLoadedBodies", () => {
  const message = (id: string, unread: boolean, body: string[]) => ({
    id,
    unread,
    body,
    from: { name: "", email: "a@x" },
    to: [],
    cc: [],
    date: "2026-12-28T10:00:00Z",
    attachments: [],
  });
  const thread = (messages: ReturnType<typeof message>[], starred = false): MailThread => ({
    id: "t1",
    accountId: "a",
    mailboxId: "inbox",
    subject: "Hi",
    messages,
    starred,
    tags: [],
    snoozedUntil: null,
  });

  it("keeps the read state opening set, so the unread dot does not come back for a moment", () => {
    const local = thread([message("m1", false, ["preview"])], true);
    const loaded = thread([message("m1", true, ["full body"])]);
    const merged = withLoadedBodies(local, loaded);
    expect(merged.messages[0]).toMatchObject({ unread: false, body: ["full body"] });
    expect(merged.starred).toBe(true);
  });

  it("takes a message the list did not have yet as the server has it", () => {
    const local = thread([message("m1", false, ["a"])]);
    const loaded = thread([message("m1", true, ["a"]), message("m2", true, ["new"])]);
    expect(withLoadedBodies(local, loaded).messages.map((m) => m.unread)).toEqual([false, true]);
  });
});
