import { describe, expect, it } from "vitest";
import {
  groupThreads,
  mapBody,
  mapMailboxes,
  mapMessage,
  mapThread,
  textParagraphs,
  type JmapEmailMeta,
  type JmapMailboxRecord,
} from "@/lib/api/wgw/mail-jmap-mapping";

const ACCOUNT = "mail-abcdefghij";

const mailboxes: JmapMailboxRecord[] = [
  { id: "b1", name: "INBOX", parentId: null, role: "inbox" },
  { id: "b2", name: "Sent", parentId: null, role: "sent" },
  { id: "b3", name: "Junk", parentId: null, role: "junk" },
  { id: "b4", name: "Projects", parentId: "b1", role: null },
  { id: "b5", name: "Old sent", parentId: null, role: "sent" },
];

function email(
  id: string,
  mailboxId: string,
  overrides: Partial<JmapEmailMeta> = {},
): JmapEmailMeta {
  return {
    id,
    blobId: `mb-${id}`,
    threadId: "t1",
    mailboxIds: { [mailboxId]: true },
    keywords: {},
    size: 100,
    receivedAt: `2026-12-2${id.length}T10:00:00Z`,
    messageId: [`${id}@example.test`],
    inReplyTo: null,
    references: null,
    from: [{ name: "Bob", email: "bob@example.test" }],
    to: [{ name: null, email: "alice@example.test" }],
    cc: null,
    subject: "Hello",
    preview: "Hi there",
    ...overrides,
  };
}

describe("mail JMAP mapping", () => {
  it("keeps the server's preview once the body is loaded, so the list row reads the same", () => {
    const body = { body: ["Field Notes weekly", "Hi there"], attachments: [] };
    const message = mapMessage(ACCOUNT, email("e1", "b1"), body);
    expect(message.body).toEqual(["Field Notes weekly", "Hi there"]);
    expect(message.preview).toBe("Hi there");
  });

  it("keeps the Bcc of a draft and marks a message whose body has not loaded", () => {
    const draft = email("e2", "b1", {
      keywords: { $draft: true },
      bcc: [{ name: null, email: "boss@example.test" }],
    });
    const pending = mapMessage(ACCOUNT, draft, undefined);
    expect(pending.bcc).toEqual([{ email: "boss@example.test" }]);
    expect(pending.bodyPending).toBe(true);
    expect(
      mapMessage(ACCOUNT, draft, { body: ["Hi"], attachments: [] }).bodyPending,
    ).toBeUndefined();
  });

  it("names system mailboxes by role and keeps folders under their parent", () => {
    const mapped = mapMailboxes(ACCOUNT, mailboxes);
    expect(mapped.map((m) => [m.id, m.role, m.parentId])).toEqual([
      [`${ACCOUNT}:inbox`, "inbox", null],
      [`${ACCOUNT}:sent`, "sent", null],
      [`${ACCOUNT}:spam`, "spam", null],
      [`${ACCOUNT}:b4`, null, `${ACCOUNT}:inbox`],
      // A second Sent is an ordinary folder: the UI has one mailbox per role.
      [`${ACCOUNT}:b5`, null, null],
    ]);
  });

  it("makes one conversation per thread and mailbox, with the user's replies from Sent shown", () => {
    const emails = [
      email("e1", "b1", { keywords: { $seen: true } }),
      email("e22", "b2", { from: [{ name: "Alice", email: "alice@example.test" }] }),
      email("e333", "b1", { keywords: { $flagged: true, travel: true, $Forwarded: true } }),
    ];
    const groups = groupThreads(ACCOUNT, mailboxes, emails);
    const inbox = groups.find((g) => g.uiMailboxId === `${ACCOUNT}:inbox`)!;
    const sent = groups.find((g) => g.uiMailboxId === `${ACCOUNT}:sent`)!;
    expect(inbox.emails.map((e) => e.id)).toEqual(["e1", "e333"]);
    expect(inbox.shown.map((e) => e.id)).toEqual(["e22"]);
    expect(sent.shown).toEqual([]);

    const thread = mapThread(inbox, new Map());
    expect(thread.id).toBe(`${ACCOUNT}:t1:b1`);
    expect(thread.messages.map((m) => m.id)).toEqual([
      `${ACCOUNT}:e1`,
      `${ACCOUNT}:e22`,
      `${ACCOUNT}:e333`,
    ]);
    expect(thread.starred).toBe(true);
    expect(thread.tags).toEqual(["travel"]);
    expect(thread.messages[2].unread).toBe(true);
    expect(thread.messages[0].body).toEqual(["Hi there"]);
  });

  it("turns a body into paragraphs, HTML and downloadable files", () => {
    const body = mapBody(ACCOUNT, {
      id: "e1",
      bodyValues: {
        "1": { value: "First line\nsame paragraph\n\n\nSecond" },
        "2": { value: "<p>Hi</p>" },
      },
      textBody: [{ partId: "1", blobId: "mb-e1-1", size: 10, name: null, type: "text/plain" }],
      htmlBody: [{ partId: "2", blobId: "mb-e1-2", size: 10, name: null, type: "text/html" }],
      attachments: [
        { partId: "3", blobId: "mb-e1-3", size: 2048, name: "plan.pdf", type: "application/pdf" },
        {
          partId: "4",
          blobId: "mb-e1-4",
          size: 50,
          name: "logo.png",
          type: "image/png",
          disposition: "inline",
          cid: "logo@x",
        },
      ],
    });
    expect(body.body).toEqual(["First line\nsame paragraph", "Second"]);
    expect(body.html).toBe("<p>Hi</p>");
    expect(body.attachments).toEqual([
      {
        id: `${ACCOUNT}:mb-e1-3`,
        name: "plan.pdf",
        sizeBytes: 2048,
        contentType: "application/pdf",
      },
    ]);
    expect(body.inlineImages).toEqual([{ cid: "logo@x", attachmentId: `${ACCOUNT}:mb-e1-4` }]);
  });

  it("points each signed remote image at the image proxy", () => {
    const body = mapBody(ACCOUNT, {
      id: "e2",
      bodyValues: { "2": { value: '<img src="https://t.example/a.png">' } },
      textBody: [],
      htmlBody: [{ partId: "2", blobId: "mb-e2-2", size: 10, name: null, type: "text/html" }],
      attachments: [],
      remoteImages: [{ url: "https://t.example/a.png", sig: "s1" }],
    });
    expect(body.remoteImages).toHaveLength(1);
    const proxy = new URL(body.remoteImages![0].proxyUrl, "http://localhost");
    expect(proxy.pathname).toBe("/api/v1/mail/images");
    expect(proxy.searchParams.get("url")).toBe("https://t.example/a.png");
    expect(proxy.searchParams.get("sig")).toBe("s1");
  });

  it("keeps only raster images with a cid as inline images", () => {
    const part = (partId: string, type: string) => ({
      partId,
      blobId: `mb-e1-${partId}`,
      size: 5,
      name: null,
      type,
      disposition: "attachment",
      cid: `c${partId}`,
    });
    const body = mapBody(ACCOUNT, {
      id: "e1",
      bodyValues: { "1": { value: "<p>Hi</p>" } },
      textBody: [],
      htmlBody: [{ partId: "1", blobId: "mb-e1-1", size: 10, name: null, type: "text/html" }],
      attachments: [part("2", "text/html"), part("3", "image/svg+xml"), part("4", "image/png")],
    });
    expect(body.inlineImages).toEqual([{ cid: "c4", attachmentId: `${ACCOUNT}:mb-e1-4` }]);
  });

  it("drops blank paragraphs", () => {
    expect(textParagraphs("\r\n\r\nOne\r\n\r\n  \r\nTwo\n")).toEqual(["One", "Two"]);
  });
});
