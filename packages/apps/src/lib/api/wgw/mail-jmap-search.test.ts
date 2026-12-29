import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JmapEmailMeta, JmapMailboxRecord } from "@/lib/api/wgw/mail-jmap-mapping";
import { uiThreadId } from "@/lib/api/wgw/mail-jmap-mapping";
import { mailSearchFilter, mailSearchOperation } from "@/lib/api/wgw/mail-jmap-search";
import type { MailServerSearch } from "@/lib/models/mail-types";
import type { JmapInvocation } from "@/lib/jmap-client/core/types";

const MAILBOXES: JmapMailboxRecord[] = [
  { id: "b1", name: "Inbox", parentId: null, role: "inbox" },
  { id: "b2", name: "Trash", parentId: null, role: "trash" },
  { id: "b3", name: "Junk", parentId: null, role: "junk" },
  { id: "b4", name: "Archive", parentId: null, role: "archive" },
];

const QUERY: MailServerSearch = {
  terms: ["quokka"],
  from: [],
  to: ["sam"],
  subject: [],
  isUnread: true,
  isStarred: false,
  hasAttachment: false,
};

function email(id: string, mailboxIds: Record<string, boolean>): JmapEmailMeta {
  return { id, threadId: `t-${id}`, mailboxIds } as unknown as JmapEmailMeta;
}

/** A server per account: ids it finds, newest first, and whether its search finished. */
function server(found: Record<string, { emails: JmapEmailMeta[]; incomplete?: boolean }>) {
  const requests: JmapInvocation[][] = [];
  const call = vi.fn(async (calls: JmapInvocation[]) => {
    requests.push(calls);
    const [, query] = calls[0] as unknown as [
      string,
      { accountId: string; position: number; limit: number },
    ];
    const all = found[query.accountId];
    if (!all) throw new Error("down");
    const page = all.emails.slice(query.position, query.position + query.limit);
    return new Map<string, [string, unknown]>([
      [
        "q",
        [
          "Email/query",
          {
            ids: page.map((e) => e.id),
            total: all.emails.length,
            searchIncomplete: all.incomplete,
          },
        ],
      ],
      ["g", ["Email/get", { list: page }]],
    ]);
  });
  const expectResponse = <T>(responses: Map<string, [string, unknown]>, id: string) =>
    responses.get(id)![1] as T;
  return { call, requests, expect: expectResponse };
}

describe("mailSearchFilter", () => {
  it("asks for every part of the search and leaves Trash and Spam out", () => {
    expect(mailSearchFilter(QUERY, MAILBOXES)).toEqual({
      operator: "AND",
      conditions: [
        { text: "quokka" },
        { operator: "OR", conditions: [{ to: "sam" }, { cc: "sam" }] },
        { notKeyword: "$seen" },
        { inMailboxOtherThan: ["b2", "b3"] },
      ],
    });
  });

  it("asks nothing when only this device can check the search", () => {
    expect(mailSearchFilter({ ...QUERY, terms: [], to: [], isUnread: false }, MAILBOXES)).toBe(
      null,
    );
  });
});

describe("mailSearchOperation", () => {
  beforeEach(() => vi.stubGlobal("navigator", { onLine: true }));
  afterEach(() => vi.unstubAllGlobals());

  it("sends one request per mailbox and keeps what it found", async () => {
    const {
      call,
      requests,
      expect: pick,
    } = server({
      me: { emails: [email("e1", { b1: true }), email("e2", { b4: true, b2: false })] },
      team: { emails: [email("e9", { b1: true })] },
    });
    const keep = vi.fn();
    const search = mailSearchOperation({
      call,
      expect: pick,
      accounts: () => [
        { accountId: "me", mailboxes: MAILBOXES },
        { accountId: "team", mailboxes: MAILBOXES },
      ],
      keep,
    });

    const page = await search(QUERY, null);

    expect(requests).toHaveLength(2);
    for (const calls of requests) {
      expect(calls.map(([name]) => name)).toEqual(["Email/query", "Email/get"]);
    }
    expect(page.threadIds.sort()).toEqual(
      [
        uiThreadId("me", "t-e1", "b1"),
        uiThreadId("me", "t-e2", "b4"),
        uiThreadId("team", "t-e9", "b1"),
      ].sort(),
    );
    expect(page).toMatchObject({ cursor: null, incomplete: false, offline: false });
    expect(keep).toHaveBeenCalledTimes(2);
  });

  it("pages per mailbox, says when a server searched only part, and survives one that fails", async () => {
    const many = Array.from({ length: 60 }, (_, n) => email(`m${n}`, { b1: true }));
    const { call, expect: pick } = server({ me: { emails: many, incomplete: true } });
    const search = mailSearchOperation({
      call,
      expect: pick,
      accounts: () => [
        { accountId: "me", mailboxes: MAILBOXES },
        { accountId: "down", mailboxes: MAILBOXES },
      ],
      keep: () => undefined,
    });

    const first = await search(QUERY, null);
    expect(first.threadIds).toHaveLength(50);
    expect(first.cursor).toEqual({ me: 50 });
    expect(first.incomplete).toBe(true);

    call.mockClear();
    const second = await search(QUERY, first.cursor);
    // Only the mailbox with more is asked again.
    expect(call).toHaveBeenCalledTimes(1);
    expect(second.threadIds).toHaveLength(10);
    expect(second.cursor).toBe(null);
  });

  it("without a connection asks nothing and says only this device was searched", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const { call, expect: pick } = server({});
    const search = mailSearchOperation({
      call,
      expect: pick,
      accounts: () => [{ accountId: "me", mailboxes: MAILBOXES }],
      keep: () => undefined,
    });
    expect(await search(QUERY, null)).toMatchObject({ offline: true, threadIds: [] });
    expect(call).not.toHaveBeenCalled();
  });
});
