import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { useDocsPageSetup } from "@/lib/use-docs-page-setup";
import { wgwIsGuestSession } from "@/lib/api/wgw/http";
import type { VersionBodyProps } from "@/version-history/version-view-bodies";
import { useVersionHistoryHost } from "@/version-history/use-version-history-host";
import { useVersionRestoreToasts } from "@/version-history/use-version-restore-toasts";
import type { VersionHistoryEditor } from "@/version-history/use-version-history";
import type { DocsCollabUrls } from "@/text-editor-core/docs-collab/docs-collab-types";
import type { DocsCollabVersions } from "@/text-editor-core/docs-collab/use-docs-collab-versions";

// Loaded with the version view, not with the editor.
const VersionMarkdownBody = lazy(() =>
  import("@/text-editor-core/src/version-history/version-markdown-body").then((m) => ({
    default: m.VersionMarkdownBody,
  })),
);

/**
 * Version history in the Docs editor (Epic #2399): the clock toggle, the shared panel,
 * the version view in place of the document, and restore notices. Only people who can
 * edit see it, never a guest (spec § Who sees history).
 */
export function useDocsVersionHistory({
  versions,
  editor,
  urls,
  permissions,
  docApiPath,
}: {
  versions: DocsCollabVersions | null | undefined;
  editor: Editor | null;
  urls: Pick<DocsCollabUrls, "nodeId" | "room"> | null | undefined;
  permissions: { editable: boolean };
  /** The file's Drive path; without it, the room's (as the workspace resolves it). */
  docApiPath: string | null | undefined;
}) {
  const nodeId = urls?.nodeId;
  const path = docApiPath ?? (urls?.room ? `/${urls.room}` : null);
  const { editable } = permissions;
  // Markdown shows the rendered body; other text (.txt, .json…) shows lines.
  const markdown = /\.(md|markdown)$/i.test(path ?? "");
  const [open, setOpen] = useState(false);
  const available = editable && Boolean(nodeId) && Boolean(versions) && !wgwIsGuestSession();
  const toggle = useCallback(() => setOpen((on) => !on), []);
  const close = useCallback(() => setOpen(false), []);
  const show = useCallback(() => setOpen(true), []);

  // Built from the stable callbacks: `versions` is a new object on every render.
  const restoreVersion = versions?.restoreVersion;
  const nameVersion = versions?.nameVersion;
  const currentText = versions?.currentText;
  const historyEditor = useMemo<VersionHistoryEditor | null>(
    () =>
      restoreVersion && nameVersion && currentText
        ? {
            restoreVersion,
            nameVersion,
            currentText,
            undoManager: () =>
              (editor ? yUndoPluginKey.getState(editor.state)?.undoManager : null) ?? null,
          }
        : null,
    [currentText, editor, nameVersion, restoreVersion],
  );

  // A Markdown version: the editor's read-only body, on the document's paper, with the word diff.
  const { pageSetup } = useDocsPageSetup(path);
  const renderMarkdown = useCallback(
    (texts: VersionBodyProps) => (
      <Suspense fallback={null}>
        <VersionMarkdownBody
          newer={texts.newer}
          older={texts.older}
          toolbar={texts.toolbar}
          pageSetup={pageSetup}
        />
      </Suspense>
    ),
    [pageSetup],
  );

  const { panel, view } = useVersionHistoryHost({
    nodeId,
    path,
    open: open && available,
    onClose: close,
    editor: historyEditor,
    dialogSurfaceClassName: "docs-dialog-surface",
    renderBody: markdown ? renderMarkdown : undefined,
    // The bar takes the format bar's place in the version's editor: the page stays put.
    toolbarClassName: markdown ? "text-editor-format-bar" : undefined,
  });

  useVersionRestoreToasts(available ? (versions?.restoreNotices ?? null) : null, {
    nameFor: useCallback((principal: string) => principal, []),
    onView: show,
  });

  return {
    /** The header toggle, or undefined when this person cannot see history. */
    toggle: available ? { open, onToggle: toggle } : undefined,
    /** The right-hand panels: history, or the one it steps in front of (Docs review). */
    panelWith: (beside: ReactNode) => (
      <>
        {available && open ? null : beside}
        {/* Last, so a closed history panel slides off the edge. */}
        {available ? panel : null}
      </>
    ),
    view,
    /** A Markdown version is on screen, with its toolbar in the format bar's place. */
    markdownVersionShown: markdown && Boolean(view),
  };
}
