import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import type * as Y from "yjs";
import { wgwIsGuestSession } from "@/lib/api/wgw/http";
import type { VersionBodyProps } from "@/version-history/version-view-bodies";
import { useVersionHistoryHost } from "@/version-history/use-version-history-host";
import { useVersionRestoreToasts } from "@/version-history/use-version-restore-toasts";
import type { VersionHistoryEditor } from "@/version-history/use-version-history";
import { guardedUndo, sheetUndoManager } from "@/sheets-core/src/collab/undo";
import type { DocsCollabUrls } from "@/text-editor-core/docs-collab/docs-collab-types";
import type { DocsCollabVersions } from "@/text-editor-core/docs-collab/use-docs-collab-versions";

// Loaded with the version view, not with the grid.
const SheetsVersionBody = lazy(() =>
  import("@/sheets-core/src/version-diff/sheets-version-body").then((m) => ({
    default: m.SheetsVersionBody,
  })),
);

/** What the Sheets shell renders: the header toggle, the panel and the version view. */
export type SheetsVersionHistory = {
  open: boolean;
  onToggle: () => void;
  panel: React.ReactNode;
  view: React.ReactNode;
};

/**
 * Version history in the Sheets editor (Epic #2399), as in Docs: the shared panel, and a
 * version shown as a read-only grid with its changes marked. Restore is one step on the
 * person's own Sheets undo stack. Only people who can edit see it, never a guest.
 */
export function useSheetsVersionHistory({
  versions,
  doc,
  urls,
  readOnly,
}: {
  versions: DocsCollabVersions | null | undefined;
  doc: Y.Doc | null;
  urls: Pick<DocsCollabUrls, "nodeId" | "room">;
  readOnly: boolean;
}): SheetsVersionHistory | undefined {
  const path = urls.room ? `/${urls.room}` : null;
  const plainCsv = /\.csv$/i.test(path ?? "");
  const [open, setOpen] = useState(false);
  const available = !readOnly && Boolean(urls.nodeId && versions) && !wgwIsGuestSession();
  const onToggle = useCallback(() => setOpen((on) => !on), []);
  const close = useCallback(() => setOpen(false), []);
  const show = useCallback(() => setOpen(true), []);

  // Built from the stable callbacks: `versions` is a new object on every render.
  const restoreVersion = versions?.restoreVersion;
  const nameVersion = versions?.nameVersion;
  const currentText = versions?.currentText;
  const editor = useMemo<VersionHistoryEditor | null>(
    () =>
      restoreVersion && nameVersion && currentText
        ? {
            restoreVersion,
            nameVersion,
            currentText,
            undoManager: () => (doc ? sheetUndoManager(doc) : null),
            // The stale-move guard (spike 9) as for every other Sheets undo.
            undoStep: () => {
              const manager = doc ? sheetUndoManager(doc) : null;
              return doc && manager ? guardedUndo(doc, manager) === "undone" : false;
            },
          }
        : null,
    [currentText, doc, nameVersion, restoreVersion],
  );
  const renderBody = useCallback(
    // Keyed: a new comparison builds a new scratch book.
    (texts: VersionBodyProps) => (
      <Suspense key={texts.id} fallback={null}>
        <SheetsVersionBody
          newer={texts.newer}
          older={texts.older}
          selected={texts.selected}
          toolbar={texts.toolbar}
          plainCsv={plainCsv}
        />
      </Suspense>
    ),
    [plainCsv],
  );

  const { panel, view } = useVersionHistoryHost({
    nodeId: urls.nodeId,
    path,
    open: open && available,
    onClose: close,
    editor,
    dialogSurfaceClassName: "sheets-dialog-surface",
    renderBody,
    // The bar takes the format bar's place in the chrome above the grid.
    toolbarClassName: "format-bar--top",
  });

  useVersionRestoreToasts(available ? (versions?.restoreNotices ?? null) : null, {
    nameFor: useCallback((principal: string) => principal, []),
    onView: show,
  });

  return available ? { open, onToggle, panel, view } : undefined;
}
