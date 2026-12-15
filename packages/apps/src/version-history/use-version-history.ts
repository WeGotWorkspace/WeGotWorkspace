import { useCallback, useMemo, useRef, useState } from "react";
import type * as Y from "yjs";
import { armRestoreUndo } from "@/lib/versions/restore-undo";
import { useFileVersions } from "@/lib/versions/use-file-versions";
import type { FileVersionsSource } from "@/lib/versions/file-versions-source";
import { liveFileVersionsSource } from "@/lib/versions/file-versions-source";
import {
  buildVersionHistoryList,
  previousVersionId,
  type VersionHistoryFilter,
} from "./version-history-list";
import { readVersionHistoryFilter, writeVersionHistoryFilter } from "./version-history-filter-pref";

/** What an open editor offers the panel (Docs and Sheets, through `useDocsCollab().versions`). */
export type VersionHistoryEditor = {
  restoreVersion: (versionId: string) => Promise<"saved" | "pending" | "unchanged">;
  nameVersion: (name: string) => Promise<"named" | "unavailable">;
  /** The live text in its stored form, for "Compare with now". */
  currentText: () => string;
  /** The person's undo manager: the restore is one step on it, the toast's Undo steps it back. */
  undoManager: () => Y.UndoManager | null;
  /** The editor's own undo of the top step, false when it dropped it (Sheets' stale-move guard). */
  undoStep?: () => boolean;
};

export type RestoreOutcome = "restored" | "pending" | "unchanged";

export type UseVersionHistoryInput = {
  nodeId: string | null | undefined;
  path?: string | null;
  open: boolean;
  /** Set inside an editor; null in a list (the server restore, no Undo). */
  editor?: VersionHistoryEditor | null;
  source?: FileVersionsSource;
};

/**
 * State and actions of the history panel (Epic #2399, spec § UI behaviour): the
 * versions, the remembered filter, the selected version, and name, rename,
 * restore and copy. Shared by every entry point so they behave the same.
 */
export function useVersionHistory({
  nodeId,
  path = null,
  open,
  editor = null,
  source = liveFileVersionsSource,
}: UseVersionHistoryInput) {
  const data = useFileVersions(nodeId, { path, source, enabled: open });
  const [filter, setFilterState] = useState<VersionHistoryFilter>(readVersionHistoryFilter);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const setFilter = useCallback((next: VersionHistoryFilter) => {
    setFilterState(next);
    writeVersionHistoryFilter(next);
  }, []);

  // Stable members only: `data` itself is a new object on every render.
  const { offline, offlineContentIds, versions, readContent, refresh } = data;
  const list = useMemo(
    () =>
      buildVersionHistoryList({
        versions,
        filter,
        isAvailable: (id) => !offline || offlineContentIds.has(id),
      }),
    [filter, offline, offlineContentIds, versions],
  );

  const selected = useMemo(
    () => list.rows.find((row) => row.version.versionId === selectedId) ?? null,
    [list.rows, selectedId],
  );
  const previousId = selectedId ? previousVersionId(versions, selectedId) : null;

  const readText = useCallback(
    async (versionId: string): Promise<string | null> => {
      const head = versions[0];
      // The open head is the live document: an editor has it newer than the server.
      if (editor && head?.sealedAt === null && head.versionId === versionId) {
        return editor.currentText();
      }
      return readContent(versionId);
    },
    [editor, readContent, versions],
  );

  /** The file as it is now: the live editor text, else the newest version. */
  const readNow = useCallback(async (): Promise<string | null> => {
    if (editor) return editor.currentText();
    const newest = versions[0];
    return newest ? readContent(newest.versionId) : null;
  }, [editor, readContent, versions]);

  const select = useCallback(
    (versionId: string | null) => {
      setSelectedId(versionId);
      // The list may predate the last save: fetch it again so "now" and the head are fresh.
      if (versionId !== null) void refresh();
    },
    [refresh],
  );

  const restoreUndo = useRef<{ undo: () => boolean }>({ undo: () => false });
  const undoRestore = useCallback(() => restoreUndo.current.undo(), []);

  const restore = useCallback(
    async (versionId: string): Promise<RestoreOutcome> => {
      if (editor) {
        const step = armRestoreUndo(editor.undoManager(), editor.undoStep);
        restoreUndo.current = step;
        const result = await editor.restoreVersion(versionId);
        // What the person types from here on is a step of its own, not part of the restore.
        step.seal();
        await refresh();
        return result === "saved" ? "restored" : result;
      }
      const result = await source.restore(versionId);
      await refresh();
      // Nothing new was sealed: the file already held this text.
      return result.beforeRestoreVersionId === null ? "unchanged" : "restored";
    },
    [editor, refresh, source],
  );

  const nameCurrent = useCallback(
    async (name: string): Promise<boolean> => {
      if (editor) {
        const result = await editor.nameVersion(name);
        await refresh();
        return result === "named";
      }
      if (!nodeId) return false;
      await source.name(nodeId, name);
      await refresh();
      return true;
    },
    [editor, nodeId, refresh, source],
  );

  const rename = useCallback(
    async (versionId: string, name: string | null) => {
      await source.rename(versionId, name);
      await refresh();
    },
    [refresh, source],
  );

  return {
    data,
    list,
    filter,
    setFilter,
    selected,
    selectedId,
    select,
    readNow,
    previousId,
    readText,
    restore,
    nameCurrent,
    rename,
    inEditor: editor !== null,
    /** Undoes the last restore; false once the person edited after it (nothing undone). */
    undo: editor ? undoRestore : null,
  };
}

export type VersionHistoryController = ReturnType<typeof useVersionHistory>;
