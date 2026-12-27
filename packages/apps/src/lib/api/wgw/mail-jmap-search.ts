import {
  type JmapEmailMeta,
  type JmapMailboxRecord,
  uiThreadId,
} from "@/lib/api/wgw/mail-jmap-mapping";
import type { MailSearchCursor, MailSearchPage, MailServerSearch } from "@/lib/models/mail-types";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { MAIL_META_PROPERTIES, type MailJmapCall } from "@/lib/offline/mail/mail-sync";

/** Results per mailbox per page. */
export const MAIL_SEARCH_PAGE = 50;

/** Older mail past the preview window, read on demand while scrolling (not kept on the device). */
const OLDER_PAGE = 100;

const LEFT_OUT = new Set(["trash", "junk"]);

type SearchedAccount = { accountId: string; mailboxes: readonly JmapMailboxRecord[] };

type FoundAccountState = { mailboxes: JmapMailboxRecord[]; emails: Map<string, JmapEmailMeta> };

type Expect = <T>(responses: Map<string, [string, unknown]>, id: string) => T;

/**
 * Mail read from the server past what the device keeps, for this page only (#401): older pages
 * while a folder is scrolled, and what a search finds. It joins the list through `older`.
 */
export function foundMailOperations(deps: {
  call: MailJmapCall;
  expect: Expect;
  accounts: Map<string, FoundAccountState>;
  older: Map<string, Map<string, JmapEmailMeta>>;
  notify: () => void;
  jmapMailboxOf: (uiMailboxId: string) => { accountId: string; mailboxId: string } | null;
}) {
  const { call, expect, accounts, older, notify, jmapMailboxOf } = deps;

  /** Found mail joins the list for this page; false when it held all of it already. */
  const keepFound = (accountId: string, list: JmapEmailMeta[]): boolean => {
    const state = accounts.get(accountId);
    const fresh = state ? list.filter((email) => !state.emails.has(email.id)) : [];
    if (!state || fresh.length === 0) return false;
    const extra = older.get(accountId) ?? new Map<string, JmapEmailMeta>();
    for (const email of fresh) {
      extra.set(email.id, email);
      state.emails.set(email.id, email);
    }
    older.set(accountId, extra);
    notify();
    return true;
  };

  /**
   * One page of mail older than what the list holds for a folder (past the preview window), read
   * from the server while scrolling. False when there is nothing older or no connection.
   */
  const loadOlder = async (uiMailboxId: string): Promise<boolean> => {
    const target = jmapMailboxOf(uiMailboxId);
    if (!target || !readBrowserOnline()) return false;
    const state = accounts.get(target.accountId);
    if (!state) return false;
    let oldest: string | null = null;
    for (const email of state.emails.values()) {
      if (!email.mailboxIds[target.mailboxId]) continue;
      if (oldest === null || email.receivedAt < oldest) oldest = email.receivedAt;
    }
    const filter = oldest
      ? { inMailbox: target.mailboxId, before: oldest }
      : { inMailbox: target.mailboxId };
    const responses = await call([
      [
        "Email/query",
        {
          accountId: target.accountId,
          filter,
          sort: [{ property: "receivedAt", isAscending: false }],
          limit: OLDER_PAGE,
        },
        "q",
      ],
      [
        "Email/get",
        {
          accountId: target.accountId,
          "#ids": { resultOf: "q", name: "Email/query", path: "/ids" },
          properties: MAIL_META_PROPERTIES,
        },
        "g",
      ],
    ]);
    return keepFound(target.accountId, expect<{ list: JmapEmailMeta[] }>(responses, "g").list);
  };

  const searchMail = mailSearchOperation({
    call,
    expect,
    accounts: () =>
      [...accounts.entries()].map(([accountId, state]) => ({
        accountId,
        mailboxes: state.mailboxes,
      })),
    keep: keepFound,
  });

  return { loadOlder, searchMail };
}

type JmapFilter = Record<string, unknown>;

/** The Email/query filter for a search, Trash and Spam left out; null when nothing to ask. */
export function mailSearchFilter(
  query: MailServerSearch,
  mailboxes: readonly JmapMailboxRecord[],
): JmapFilter | null {
  const conditions: JmapFilter[] = [
    ...query.terms.map((text) => ({ text })),
    ...query.from.map((from) => ({ from })),
    // "to:" covers Cc too, as the search on this device does.
    ...query.to.map((to) => ({ operator: "OR", conditions: [{ to }, { cc: to }] })),
    ...query.subject.map((subject) => ({ subject })),
  ];
  if (query.isUnread) conditions.push({ notKeyword: "$seen" });
  if (query.isStarred) conditions.push({ hasKeyword: "$flagged" });
  if (query.hasAttachment) conditions.push({ hasAttachment: true });
  if (conditions.length === 0) return null;
  const leftOut = mailboxes.filter((mailbox) => LEFT_OUT.has(mailbox.role ?? ""));
  if (leftOut.length > 0) {
    conditions.push({ inMailboxOtherThan: leftOut.map((mailbox) => mailbox.id) });
  }
  return { operator: "AND", conditions };
}

/**
 * The server half of a Mail search (#401): one request per mailbox (Email/query and Email/get
 * of what it found), all mailboxes at once. Found mail is handed to `keep` so it joins the list;
 * the answer names the conversations it is in.
 */
export function mailSearchOperation(deps: {
  call: MailJmapCall;
  expect: Expect;
  accounts: () => SearchedAccount[];
  keep: (accountId: string, emails: JmapEmailMeta[]) => void;
}) {
  return async (
    query: MailServerSearch,
    cursor: MailSearchCursor | null,
  ): Promise<MailSearchPage> => {
    if (!readBrowserOnline())
      return { threadIds: [], cursor: null, incomplete: false, offline: true };
    const threadIds = new Set<string>();
    const next: MailSearchCursor = {};
    let incomplete = false;
    const searched = deps
      .accounts()
      .filter((account) => cursor === null || cursor[account.accountId] !== undefined);
    await Promise.all(
      searched.map(async ({ accountId, mailboxes }) => {
        const filter = mailSearchFilter(query, mailboxes);
        if (!filter) return;
        const position = cursor?.[accountId] ?? 0;
        try {
          const responses = await deps.call([
            [
              "Email/query",
              {
                accountId,
                filter,
                sort: [{ property: "receivedAt", isAscending: false }],
                position,
                limit: MAIL_SEARCH_PAGE,
                calculateTotal: true,
              },
              "q",
            ],
            [
              "Email/get",
              {
                accountId,
                "#ids": { resultOf: "q", name: "Email/query", path: "/ids" },
                properties: MAIL_META_PROPERTIES,
              },
              "g",
            ],
          ]);
          const found = deps.expect<{ ids: string[]; total?: number; searchIncomplete?: boolean }>(
            responses,
            "q",
          );
          const list = deps.expect<{ list: JmapEmailMeta[] }>(responses, "g").list;
          if (found.searchIncomplete) incomplete = true;
          deps.keep(accountId, list);
          const shown = new Set(
            mailboxes.filter((mailbox) => !LEFT_OUT.has(mailbox.role ?? "")).map((m) => m.id),
          );
          for (const email of list) {
            for (const [mailboxId, on] of Object.entries(email.mailboxIds)) {
              if (on && shown.has(mailboxId)) {
                threadIds.add(uiThreadId(accountId, email.threadId, mailboxId));
              }
            }
          }
          const reached = position + found.ids.length;
          if (found.ids.length > 0 && reached < (found.total ?? 0)) next[accountId] = reached;
        } catch {
          // This mailbox did not answer: the others still count, and the search says so.
          incomplete = true;
        }
      }),
    );
    return {
      threadIds: [...threadIds],
      cursor: Object.keys(next).length > 0 ? next : null,
      incomplete,
      offline: false,
    };
  };
}
