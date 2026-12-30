import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useMailPrefs } from "@/lib/mail-prefs";
import { useMailSignatures } from "@/lib/mail/mail-signatures";
import { useAppToast } from "@/hooks/use-app-toast";
import type {
  MailAPIOperations,
  MailMailbox,
  MailThread,
  MailUIData,
} from "@/lib/models/mail-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import type { WorkspaceAppHandle } from "@/workspace-app/src/workspace-app";
import { mergeMailLabels, type MailUILabels } from "@/mail-core/src/mail-labels";
import {
  mailSearchIsEmpty,
  parseMailSearch,
  type MailSearchScope,
  threadMatchesSearch,
  threadMatchesTags,
} from "@/mail-core/src/mail-search";
import { useMailServerSearch } from "@/mail-core/src/use-mail-server-search";
import { mailTagsInUse, sortThreadsDesc, threadUnread } from "@/mail-core/src/mail-thread-utils";
import {
  applyMailFilters,
  messageRows,
  NO_MAIL_FILTERS,
  type MailListFilters,
} from "@/mail-core/src/mail-list-model";
import {
  MAIL_VIEW_ALL_INBOXES,
  MAIL_VIEW_UNREAD,
  threadsForView,
  viewTitle,
} from "@/mail-core/src/mail-views";

export type UseMailShellArgs = {
  data: MailUIData;
  session: WorkspaceSession;
  labels?: Partial<MailUILabels>;
  operations?: MailAPIOperations;
  /** Fixed "now" (stories); the live clock when absent. */
  now?: Date;
  initialView?: string;
  onViewChange?: (view: string) => void;
};

const SYNC_FAILED = "Could not sync this change. Please try again.";

/** Mail workspace shell state: the threads, the open view, search and the viewer's addresses. */
export function useMailShell({
  data,
  session,
  labels,
  operations,
  now,
  initialView,
  onViewChange,
}: UseMailShellArgs) {
  const L = useMemo(() => mergeMailLabels(labels), [labels]);
  const prefs = useMailPrefs();
  const { signatures, renamed: signatureRenames } = useMailSignatures(operations?.signatures);
  const [threads, setThreads] = useState<MailThread[]>(data.threads);
  useEffect(() => setThreads(data.threads), [data.threads]);
  const [mailboxes, setMailboxes] = useState<MailMailbox[]>(data.mailboxes);
  useEffect(() => setMailboxes(data.mailboxes), [data.mailboxes]);
  const [view, setViewState] = useState(initialView ?? MAIL_VIEW_ALL_INBOXES);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchScope, setSearchScope] = useState<MailSearchScope>("all");
  const [filters, setFilters] = useState<MailListFilters>(NO_MAIL_FILTERS);
  const [threaded, setThreaded] = useState(prefs.threaded);
  useEffect(() => setThreaded(prefs.threaded), [prefs.threaded]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceLayoutRef = useRef<WorkspaceAppHandle>(null);
  const { show, showError } = useAppToast();
  const showMutationError = useCallback(() => showError(SYNC_FAILED), [showError]);

  const clock = useCallback(() => now ?? new Date(), [now]);
  const nowDate = clock();

  const myEmails = useMemo(() => {
    const emails = new Set(data.accounts.map((account) => account.address.toLowerCase()));
    if (session.user.email) emails.add(session.user.email.toLowerCase());
    return emails;
  }, [data.accounts, session.user.email]);

  // Unread keeps a thread that was read during this visit, so the open row stays put.
  // Each id maps to the mailbox it was kept in; the map starts over on every view change.
  const [keepUnread, setKeepUnread] = useState<ReadonlyMap<string, string>>(new Map());
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = useCallback(
    (next: string) => {
      // Selecting the view that is already open must not drop the thread being read.
      if (next !== viewRef.current) setKeepUnread(new Map());
      viewRef.current = next;
      setViewState(next);
      onViewChange?.(next);
    },
    [onViewChange],
  );

  const query = useMemo(
    () => parseMailSearch(searchQuery, searchScope),
    [searchQuery, searchScope],
  );
  const searching = !mailSearchIsEmpty(query);
  const serverSearch = useMailServerSearch(operations, query);
  const nowKey = nowDate.getTime();
  const viewThreads = useMemo(
    () => threadsForView(threads, mailboxes, view, new Date(nowKey), keepUnread),
    [threads, mailboxes, view, nowKey, keepUnread],
  );
  useEffect(() => {
    if (view !== MAIL_VIEW_UNREAD) return;
    // Also refreshes the mailbox of an unread thread that moved since it was first kept.
    const unread = viewThreads
      .filter(threadUnread)
      .filter((thread) => keepUnread.get(thread.id) !== thread.mailboxId);
    if (unread.length === 0) return;
    setKeepUnread((prev) => {
      const next = new Map(prev);
      for (const thread of unread) next.set(thread.id, thread.mailboxId);
      return next;
    });
  }, [view, viewThreads, keepUnread]);
  const visibleThreads = useMemo(() => {
    let rows = viewThreads;
    if (searching) {
      // A search looks through all mail, except Trash and Spam.
      const hidden = new Set(
        mailboxes
          .filter((mailbox) => mailbox.role === "trash" || mailbox.role === "spam")
          .map((mailbox) => mailbox.id),
      );
      // What the server found counts too: a word deep in a body, or mail this device lacks.
      rows = sortThreadsDesc(
        threads
          .filter((thread) => !hidden.has(thread.mailboxId))
          .filter(
            (thread) =>
              threadMatchesSearch(thread, query) ||
              (serverSearch.hits.has(thread.id) && threadMatchesTags(thread, query)),
          ),
      );
    }
    const filtered = applyMailFilters(rows, filters);
    return threaded ? filtered : messageRows(filtered);
  }, [viewThreads, searching, threads, mailboxes, query, filters, threaded, serverSearch.hits]);

  /** Every tag in use, for the sidebar and the tag menu. */
  const allTags = useMemo(() => mailTagsInUse(threads), [threads]);

  const viewLabel = viewTitle(
    view,
    { accounts: data.accounts, mailboxes },
    {
      allInboxes: L.viewAllInboxes,
      starred: L.viewStarred,
      snoozed: L.viewSnoozed,
      unread: L.viewUnread,
      roles: {
        drafts: L.viewAllDrafts,
        sent: L.viewAllSent,
        archive: L.viewAllArchive,
        spam: L.viewAllSpam,
        trash: L.viewAllTrash,
      },
    },
  );

  /** Makes a folder: it is in the tree at once, and the backend is told. A refusal takes it out again. */
  const createMailbox = useCallback(
    async (
      accountId: string,
      parentId: string | null,
      name: string,
    ): Promise<MailMailbox | null> => {
      const draft: MailMailbox = {
        id: `${accountId}:f-new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        accountId,
        role: null,
        name,
        parentId,
      };
      setMailboxes((prev) => [...prev, draft]);
      if (!operations?.createMailbox) return draft;
      try {
        const stored = await operations.createMailbox({ accountId, parentId, name });
        setMailboxes((prev) => prev.map((mailbox) => (mailbox.id === draft.id ? stored : mailbox)));
        return stored;
      } catch {
        setMailboxes((prev) => prev.filter((mailbox) => mailbox.id !== draft.id));
        showError(L.folderCreateFailed);
        return null;
      }
    },
    [L.folderCreateFailed, operations, showError],
  );

  return {
    L,
    prefs,
    signatures,
    signatureRenames,
    data,
    mailboxes,
    createMailbox,
    session,
    operations,
    clock,
    nowDate,
    myEmails,
    threads,
    setThreads: setThreads as Dispatch<SetStateAction<MailThread[]>>,
    view,
    setView,
    viewLabel,
    viewThreads,
    allTags,
    visibleThreads,
    searching,
    serverSearch,
    searchQuery,
    setSearchQuery,
    searchScope,
    setSearchScope,
    filters,
    setFilters,
    threaded,
    setThreaded,
    searchInputRef,
    workspaceLayoutRef,
    show,
    showError,
    showMutationError,
  };
}

export type MailShellState = ReturnType<typeof useMailShell>;
