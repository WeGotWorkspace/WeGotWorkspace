import { useDocsSuggestionsOutsideClick } from "./use-docs-suggestions-outside-click";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import "@/text-editor-core/src/text-editor-track-changes-augmentation";
import {
  editorHasTrackChanges,
  getDocsTrackChangeGroups,
  scrollTrackChangeIntoView,
  type DocsTrackChangeGroup,
} from "@/text-editor-core/src/text-editor-track-changes";
import type * as Y from "yjs";
import type { DocsCommentAuthor } from "@/text-editor-core/docs-collab/docs-comments-types";
import { createDocsThreadsMemory, type DocsThreadsMemoryClient } from "./docs-threads-memory";
import type { DocsFileThread, DocsThreadsClient } from "./docs-threads-types";
import type {
  DocsSuggestionThread,
  DocsSuggestionWithThread,
} from "@/text-editor-core/docs-collab/docs-suggestions-types";
import { suggestionAuthorFromThread } from "./docs-suggestions/docs-suggestion-author";
import { useDocsSuggestionsActive } from "./use-docs-suggestions-active";
import { useDocsSuggestionsMutations } from "./use-docs-suggestions-mutations";
import { useDocsSuggestionThreadRoots } from "./use-docs-suggestions-thread-roots";
import { useDocsThreadsSource, type DocsThreadsSource } from "./use-docs-threads-source";

export type UseDocsSuggestionsOptions = {
  ydoc: Y.Doc | null;
  currentUser: DocsCommentAuthor;
  docPath?: string | null;
  threadsClient?: DocsThreadsClient | null;
  threadsSource?: DocsThreadsSource;
  pollThreads?: boolean;
};

export type UseDocsSuggestionsResult = {
  suggestions: DocsSuggestionWithThread[];
  archivedSuggestions: DocsSuggestionWithThread[];
  activeChangeId: string | null;
  selectSuggestion: (changeId: string) => void;
  clearActiveSuggestion: () => void;
  activateSuggestionFromMark: (changeId: string) => void;
  acceptSuggestion: (changeId: string) => void;
  rejectSuggestion: (changeId: string) => void;
  addReply: (changeId: string, body: string) => void;
  toggleReaction: (changeId: string, emoji: string) => void;
};

/**
 * `journal` is the suggestion's thread root, archived or not: the author stays
 * known even when an orphan prune archived the journal of a change that came
 * back. Replies and reactions come from the open `thread` only.
 */
function mergeSuggestionWithThread(
  suggestion: DocsTrackChangeGroup,
  thread: DocsSuggestionThread | undefined,
  journal: DocsFileThread | undefined,
): DocsSuggestionWithThread {
  return {
    ...suggestion,
    ...suggestionAuthorFromThread(journal?.createdBy),
    hasThread: Boolean(journal),
    timestamp: journal?.createdAt || suggestion.timestamp,
    messages: thread?.messages ?? [],
    reactions: thread?.reactions,
  };
}

function mergeArchivedWithSnapshot(
  archived: DocsSuggestionWithThread,
  snapshot: DocsTrackChangeGroup | undefined,
): DocsSuggestionWithThread {
  if (!snapshot) return archived;
  return {
    ...archived,
    timestamp: archived.timestamp || snapshot.timestamp,
    from: archived.from === Number.MAX_SAFE_INTEGER ? snapshot.from : archived.from,
    to: archived.to === Number.MAX_SAFE_INTEGER ? snapshot.to : archived.to,
    anchorText: archived.anchorText || snapshot.anchorText,
    summary: archived.summary || snapshot.summary,
    parts: archived.parts.length > 0 ? archived.parts : snapshot.parts,
  };
}

const FALLBACK_DOC_PATH = "/users/bob/docs/plan.md";

/** Same suggestions, positions and text included: no reason to render again. */
function sameTrackChangeGroups(
  a: readonly DocsTrackChangeGroup[],
  b: readonly DocsTrackChangeGroup[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.length === 0 || JSON.stringify(a) === JSON.stringify(b);
}

function isMemoryClient(client: DocsThreadsClient): client is DocsThreadsMemoryClient {
  return "setActor" in client;
}

export function useDocsSuggestions(
  editor: Editor | null,
  options?: UseDocsSuggestionsOptions,
): UseDocsSuggestionsResult {
  const currentUser = options?.currentUser ?? { id: "", name: "" };
  const docPath = options?.docPath ?? null;
  const threadsClient = options?.threadsClient;
  const threadsSource = options?.threadsSource;

  const fallbackClient = useRef<DocsThreadsClient | null>(null);
  if (fallbackClient.current == null && threadsClient == null) {
    fallbackClient.current = createDocsThreadsMemory(docPath ?? FALLBACK_DOC_PATH, currentUser);
  }
  const resolvedClient = threadsClient ?? fallbackClient.current;
  if (resolvedClient && isMemoryClient(resolvedClient)) {
    resolvedClient.setActor(currentUser);
  }

  const ownedSource = useDocsThreadsSource({
    client: threadsSource ? null : resolvedClient,
    path: threadsSource ? null : (docPath ?? FALLBACK_DOC_PATH),
    poll: Boolean(options?.pollThreads && !threadsSource),
  });
  const source = threadsSource ?? ownedSource;

  const [editorSuggestions, setEditorSuggestions] = useState<DocsTrackChangeGroup[]>([]);
  const [archivedSnapshots, setArchivedSnapshots] = useState<Map<string, DocsTrackChangeGroup>>(
    () => new Map(),
  );
  const { activeChangeId, setActiveChangeId, clearActiveSuggestion } =
    useDocsSuggestionsActive(editor);
  useDocsSuggestionsOutsideClick(activeChangeId, clearActiveSuggestion);
  const threads = source.suggestions;

  const threadMap = useMemo(
    () => new Map(threads.map((thread) => [thread.changeId, thread])),
    [threads],
  );
  const journalMap = useMemo(
    () =>
      new Map(
        source.fileThreads.flatMap((thread) =>
          thread.kind === "suggestion" && thread.changeId ? [[thread.changeId, thread]] : [],
        ),
      ),
    [source.fileThreads],
  );

  const suggestions = useMemo(
    () =>
      editorSuggestions.map((suggestion) =>
        mergeSuggestionWithThread(
          suggestion,
          threadMap.get(suggestion.changeId),
          journalMap.get(suggestion.changeId),
        ),
      ),
    [editorSuggestions, journalMap, threadMap],
  );

  const archivedSuggestions = useMemo(() => {
    const liveIds = new Set(editorSuggestions.map((item) => item.changeId));
    return source.archivedSuggestions
      .filter((item) => !liveIds.has(item.changeId))
      .map((item) => mergeArchivedWithSnapshot(item, archivedSnapshots.get(item.changeId)));
  }, [archivedSnapshots, editorSuggestions, source.archivedSuggestions]);

  useEffect(() => {
    if (!editor || !editorHasTrackChanges(editor)) {
      setEditorSuggestions([]);
      return;
    }

    const syncSuggestions = () => {
      const next = getDocsTrackChangeGroups(editor);
      // Most keys change no suggestion: keep the old list, so the workspace does not render.
      setEditorSuggestions((current) => (sameTrackChangeGroups(current, next) ? current : next));
      setActiveChangeId((current) =>
        current && next.some((item) => item.changeId === current) ? current : null,
      );
    };

    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction?.docChanged) return;
      syncSuggestions();
    };

    syncSuggestions();
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, setActiveChangeId]);

  const { addReply, toggleReaction, archiveSuggestion, ensureSuggestionRoot } =
    useDocsSuggestionsMutations({
      client: resolvedClient,
      path: docPath ?? FALLBACK_DOC_PATH,
      source,
      currentUser,
    });

  useDocsSuggestionThreadRoots({
    editor,
    fileThreads: source.fileThreads,
    ensureSuggestionRoot,
    // Before the file's list has loaded every suggestion looks rootless.
    enabled: Boolean(resolvedClient) && source.loaded,
  });

  useEffect(() => {
    if (!editor || !editorHasTrackChanges(editor) || !resolvedClient || !source.loaded) return;
    const activeChangeIds = new Set(getDocsTrackChangeGroups(editor).map((item) => item.changeId));
    for (const thread of source.fileThreads) {
      if (thread.kind !== "suggestion" || thread.archived) continue;
      if (!thread.changeId || activeChangeIds.has(thread.changeId)) continue;
      archiveSuggestion(thread.changeId);
    }
  }, [
    archiveSuggestion,
    editor,
    editorSuggestions,
    resolvedClient,
    source.fileThreads,
    source.loaded,
  ]);

  const selectSuggestion = useCallback(
    (changeId: string) => {
      setActiveChangeId(changeId);
    },
    [setActiveChangeId],
  );

  const activateSuggestionFromMark = useCallback(
    (changeId: string) => {
      setActiveChangeId(changeId);
      if (!editor) return;
      scrollTrackChangeIntoView(editor, changeId);
    },
    [editor, setActiveChangeId],
  );

  const rememberSnapshot = useCallback((changeId: string, snapshot?: DocsTrackChangeGroup) => {
    if (!snapshot) return;
    setArchivedSnapshots((prev) => {
      const next = new Map(prev);
      next.set(changeId, snapshot);
      return next;
    });
  }, []);

  const snapshotForChange = useCallback(
    (changeId: string): DocsTrackChangeGroup | undefined => {
      if (!editor || !editorHasTrackChanges(editor)) return undefined;
      return getDocsTrackChangeGroups(editor).find((item) => item.changeId === changeId);
    },
    [editor],
  );

  const acceptSuggestion = useCallback(
    (changeId: string) => {
      if (!editor) return;
      const snapshot = snapshotForChange(changeId);
      rememberSnapshot(changeId, snapshot);
      editor.commands.acceptChange(changeId);
      archiveSuggestion(changeId, snapshot);
      setActiveChangeId((current) => (current === changeId ? null : current));
    },
    [archiveSuggestion, editor, rememberSnapshot, setActiveChangeId, snapshotForChange],
  );

  const rejectSuggestion = useCallback(
    (changeId: string) => {
      if (!editor) return;
      const snapshot = snapshotForChange(changeId);
      rememberSnapshot(changeId, snapshot);
      editor.commands.rejectChange(changeId);
      archiveSuggestion(changeId, snapshot);
      setActiveChangeId((current) => (current === changeId ? null : current));
    },
    [archiveSuggestion, editor, rememberSnapshot, setActiveChangeId, snapshotForChange],
  );

  return {
    suggestions,
    archivedSuggestions,
    activeChangeId,
    selectSuggestion,
    clearActiveSuggestion,
    activateSuggestionFromMark,
    acceptSuggestion,
    rejectSuggestion,
    addReply,
    toggleReaction,
  };
}
