import { useCallback, useMemo, useRef, useState, type SetStateAction } from "react";
import type * as Y from "yjs";
import { createDocsCommentId } from "@/docs-core/src/collab/docs-comments-map";
import { createDocsThreadsLiveClient } from "@/docs-core/src/collab/docs-threads-live";
import { createDocsThreadsMemory } from "@/docs-core/src/collab/docs-threads-memory";
import { docsThreadsPathFromRoom } from "@/docs-core/src/collab/docs-threads-path";
import { useDocsCommentsMutations } from "@/docs-core/src/collab/use-docs-comments-mutations";
import { useDocsThreadsSource } from "@/docs-core/src/collab/use-docs-threads-source";
import type {
  DocsCommentAuthor,
  DocsCommentThread,
} from "@/text-editor-core/docs-collab/docs-comments-types";
import { anchorComment, type CellAnchor } from "@/sheets-core/src/comments/cell-comments";

/** What the spreadsheet needs to show and write comments; the threads are Docs file threads. */
export type SheetsComments = {
  /** Open and resolved threads, newest last; the draft is not among them. */
  threads: DocsCommentThread[];
  draft: { thread: DocsCommentThread; anchor: CellAnchor } | null;
  currentUser: DocsCommentAuthor;
  /** Can comment (view-only shares read the threads but cannot write). */
  canComment: boolean;
  startDraft: (anchor: CellAnchor, label: string) => void;
  cancelDraft: () => void;
  addReply: (threadId: string, body: string) => void;
  toggleReaction: (threadId: string, emoji: string) => void;
  resolveThread: (threadId: string) => void;
  /** Creates a thread with this first message and returns its id; null when it cannot. */
  createThread: (anchorText: string, body: string) => Promise<string | null>;
};

/**
 * Comments on cells, on the Docs threads client (JMAP `ThreadEntry`, subject `file`): the
 * same journals, push and poll as a Doc's comments. A new comment is a draft card first; its first message
 * creates the thread and pins it to the cell in the collab doc.
 */
export function useSheetsComments({
  doc,
  room,
  live,
  currentUser,
  canComment,
}: {
  doc: Y.Doc | null;
  room: string | undefined;
  /** The live API; otherwise an in-memory client (stories, tests). */
  live: boolean;
  currentUser: DocsCommentAuthor;
  canComment: boolean;
}): SheetsComments {
  const path = docsThreadsPathFromRoom(room);
  const client = useMemo(
    () =>
      live && path ? createDocsThreadsLiveClient() : createDocsThreadsMemory(path ?? undefined),
    [live, path],
  );
  const source = useDocsThreadsSource({ client, path, poll: live && Boolean(path) });

  const [draft, setDraftState] = useState<SheetsComments["draft"]>(null);
  const draftThreadRef = useRef<DocsCommentThread | null>(null);
  const draftAnchorRef = useRef<CellAnchor | null>(null);
  const setDraftThread = useCallback((next: SetStateAction<DocsCommentThread | null>) => {
    const value = typeof next === "function" ? next(draftThreadRef.current) : next;
    draftThreadRef.current = value;
    if (!value) draftAnchorRef.current = null;
    setDraftState(
      value && draftAnchorRef.current ? { thread: value, anchor: draftAnchorRef.current } : null,
    );
  }, []);
  const cancelDraft = useCallback(() => setDraftThread(null), [setDraftThread]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);

  const mutations = useDocsCommentsMutations({
    client,
    path,
    source,
    editor: null,
    currentUser,
    activeThreadId,
    draftThreadRef,
    setDraftThread,
    setActiveThreadId,
    cancelDraft,
    canMutateComments: canComment,
  });

  const startDraft = useCallback(
    (anchor: CellAnchor, label: string) => {
      if (!canComment) return;
      draftAnchorRef.current = anchor;
      setDraftThread({
        id: createDocsCommentId(),
        anchorText: label,
        createdAt: new Date().toISOString(),
        createdBy: currentUser,
        resolved: false,
        messages: [],
      });
    },
    [canComment, currentUser, setDraftThread],
  );

  const { addReply: addReplyRaw, toggleReaction: reactRaw, resolveThread: resolveRaw } = mutations;
  const addReply = useCallback(
    (threadId: string, body: string) => {
      const anchor = draftThreadRef.current?.id === threadId ? draftAnchorRef.current : null;
      // Pin first: the others see the marker as the thread lands on the server.
      if (anchor && doc && body.trim()) anchorComment(doc, threadId, anchor);
      void addReplyRaw(threadId, body);
    },
    [addReplyRaw, doc],
  );

  const { upsert } = source;
  const createThread = useCallback(
    async (anchorText: string, body: string) => {
      if (!canComment || !path) return null;
      const id = createDocsCommentId();
      upsert(await client.create(path, { id, kind: "comment", body, anchorText }));
      return id;
    },
    [canComment, client, path, upsert],
  );

  return useMemo(
    () => ({
      createThread,
      threads: source.comments,
      draft,
      currentUser,
      canComment,
      startDraft,
      cancelDraft,
      addReply,
      toggleReaction: (threadId: string, emoji: string) => void reactRaw(threadId, emoji),
      resolveThread: (threadId: string) => void resolveRaw(threadId),
    }),
    [
      addReply,
      createThread,
      canComment,
      cancelDraft,
      currentUser,
      draft,
      reactRaw,
      resolveRaw,
      source.comments,
      startDraft,
    ],
  );
}
