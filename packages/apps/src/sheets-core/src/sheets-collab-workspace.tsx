import { useEffect, useMemo, useState } from "react";
import * as Y from "yjs";
import { CollectionState } from "@/collection-state/src/collection-state";
import { useConnectivity } from "@/hooks/use-connectivity";
import { collabShapeIdForPath } from "@/lib/collab/collab-document-shape";
import { loadCollabContentCodec } from "@/lib/collab/collab-content-codec";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import { NoticeBar } from "@/notice-bar/src/notice-bar";
import { useSyncRetryNotice } from "@/notice-bar/src/use-sync-retry-notice";
import { DocsConflictDialog } from "@/docs-core/src/collab/docs-conflict-dialog";
import { DocsCollabStatusIndicator } from "@/docs-core/src/collab/docs-collab-status-indicator";
import { useSheetsVersionHistory } from "@/sheets-core/src/version-diff/use-sheets-version-history";
import { useDocsCollabFailedSync } from "@/docs-core/src/collab/use-docs-collab-failed-sync";
import { useDocsCollabStatusIndicator } from "@/docs-core/src/collab/use-docs-collab-status-indicator";
import { docsLabels } from "@/docs-core/src/docs-labels";
import { formatDocLastEdited } from "@/docs-core/src/docs-last-edited";
import { isToastDocStatus } from "@/text-editor-core/docs-collab/docs-collab-status";
import { DocsCollabPresenceChrome } from "@/text-editor-core/docs-collab/docs-collab-presence-chrome";
import { mergeCollabPresencePeers } from "@/text-editor-core/docs-collab/docs-collab-presence-peers";
import { useDocsCollabAwarenessPresence } from "@/text-editor-core/docs-collab/use-docs-collab-awareness-presence";
import type { DocsCollabWireOperations } from "@/text-editor-core/docs-collab/docs-collab-wire";
import {
  useDocsExternalWritePrompt,
  useDocsExternalWriteRequest,
} from "@/text-editor-core/docs-collab/use-docs-external-write-prompt";
import { expectsServerContent } from "@/text-editor-core/docs-collab/use-docs-collab-content-gate";
import { type DocsCollabUrls, useDocsCollab } from "@/text-editor-core/docs-collab/use-docs-collab";
import {
  isYcsvEmpty,
  readYcsv,
  registerYcsvShape,
  seedYcsv,
  YCSV_SHAPE_ID,
} from "@/sheets-core/src/collab";
import { NEW_SPREADSHEET_TEXT } from "@/sheets-core/src/sheets-files";
import type { EngineMode } from "@/sheets-core/src/engine/host";
import { LOCAL } from "@/sheets-core/src/model/workbook";
import { sheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsWorkspace } from "@/sheets-core/src/sheets-workspace";
import { useImportedNotes } from "@/sheets-core/src/comments/use-imported-notes";
import { useSheetsComments } from "@/sheets-core/src/comments/use-sheets-comments";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { detailFooterLastEditedTag } from "@/workspace-shell/src/detail-footer-last-edited-tag";

registerYcsvShape();

export type SheetsCollabWorkspaceProps = {
  session: WorkspaceSession;
  /** The name others see next to my cursor. */
  userName: string;
  /** The file name in the header. */
  title: string;
  /** Room and endpoints of the Drive file (Docs' `buildDocsEditorUrls`). */
  urls: DocsCollabUrls;
  wire: DocsCollabWireOperations;
  engine?: EngineMode;
  onRename?: () => void;
  onLogout?: () => void;
  /** A `.csv`: a YCSV-only change offers a `.ycsv` copy (spec §2.4). */
  onSaveAsYcsv?: (ycsvText: string) => void;
  onBackToHome?: () => void;
  onShare?: () => void;
  /**
   * Comments on cells: on (the default) unless the host turns them off; writing needs
   * `canComment` (the file's share rights, as Docs).
   */
  comments?: boolean;
  canComment?: boolean;
  /** View or comment rights: no writes to the spreadsheet (the server refuses them too). */
  readOnly?: boolean;
  /** The file's API path, for its pending import report. */
  importReportPath?: string | null;
};

/**
 * A spreadsheet on the shared collab session (the Docs engine with the `ycsv` shape):
 * WebRTC mesh + HTTP fallback, IndexedDB, the save queue to the file + gzip sidecar,
 * outside-write handling and presence. The grid draws the others' cells from awareness.
 */
export function SheetsCollabWorkspace({
  session,
  userName,
  title,
  urls,
  wire,
  engine = "worker",
  onRename,
  onLogout,
  onSaveAsYcsv,
  onBackToHome,
  onShare,
  comments: commentsEnabled = true,
  canComment = true,
  readOnly = false,
  importReportPath = null,
}: SheetsCollabWorkspaceProps) {
  const shapedUrls = useMemo(
    () => ({
      ...urls,
      documentFormat: "text" as const,
      // `csv` for a `.csv` (seeded as plain CSV), else `ycsv`.
      documentShape: collabShapeIdForPath(urls.room) ?? YCSV_SHAPE_ID,
    }),
    [urls],
  );
  const externalWriteRequest = useDocsExternalWriteRequest(shapedUrls);
  const collab = useDocsCollab({
    userName,
    username: session.user.username,
    autoJoin: true,
    urls: externalWriteRequest.urls,
    wire,
    readOnly,
  });
  const collabSession = collab.session;
  const doc = collabSession?.ydoc ?? null;
  const awareness = collabSession?.awareness;
  const { onMarkdownChange } = collab;

  // Every local gesture (origin "local") and every undo/redo step is a change to save.
  useEffect(() => {
    if (!doc) return undefined;
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === LOCAL || origin instanceof Y.UndoManager)
        onMarkdownChange(() => readYcsv(doc));
    };
    doc.on("update", onUpdate);
    return () => doc.off("update", onUpdate);
  }, [doc, onMarkdownChange]);

  // An empty file (Drive's "New spreadsheet", an empty upload) opens as a new spreadsheet.
  // The seed is deterministic, so two people opening it at once build the same sheet. Only a
  // file the server confirmed empty (or one not on the server yet) gets the template: a slow
  // or failed read, or an offline open, leaves the grid loading, so a file that has content
  // is never saved over with the template.
  const ready = Boolean(doc && collab.joined && !collab.awaitingContent);
  const knownEmpty = collab.serverTextEmpty || !expectsServerContent(urls);
  const [, setSeeded] = useState(0);
  const [legacySeedError, setLegacySeedError] = useState<Error | null>(null);
  const seedError = collab.seedError ?? legacySeedError;
  useEffect(() => {
    if (!doc || !ready || !isYcsvEmpty(doc)) return;
    const plainCsv = title.toLowerCase().endsWith(".csv");
    // A `.csv` room Docs edited before Sheets took `.csv` over holds the editor's fragment:
    // its text (an offline edit included) becomes the sheet.
    if (doc.share.has("default") && doc.getXmlFragment("default").length > 0) {
      let cancelled = false;
      void loadCollabContentCodec().then(({ readContentFromYDoc }) => {
        if (cancelled || !isYcsvEmpty(doc)) return;
        try {
          seedYcsv(doc, readContentFromYDoc(doc, "text"), { origin: "seed", plainCsv });
        } catch (error) {
          // Too large: the doc stays empty (nothing saves) and the error state shows.
          setLegacySeedError(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        setSeeded((count) => count + 1);
      });
      return () => {
        cancelled = true;
      };
    }
    if (!knownEmpty) return;
    seedYcsv(doc, plainCsv ? "A,B,C,D,E,F\n" : NEW_SPREADSHEET_TEXT, { origin: "seed" });
    setSeeded((count) => count + 1);
  }, [doc, knownEmpty, ready, title]);

  const commentAuthor = useMemo(
    () => ({ id: session.user.username || userName, name: userName }),
    [session.user.username, userName],
  );
  const comments = useSheetsComments({
    doc,
    room: urls.room,
    live: wgwLiveApiEnabled(),
    currentUser: commentAuthor,
    canComment,
  });
  useImportedNotes({
    doc,
    ready: ready && !isYcsvEmpty(doc as Y.Doc),
    canComment,
    createThread: comments.createThread,
  });

  const awarenessPeers = useDocsCollabAwarenessPresence(awareness);
  const presencePeers = useMemo(
    () =>
      collabSession
        ? mergeCollabPresencePeers(awarenessPeers, collab.peers, collabSession.user.name)
        : [],
    [awarenessPeers, collab.peers, collabSession],
  );
  const user = useMemo(
    () =>
      collabSession
        ? {
            id: session.user.username || collabSession.user.name,
            name: collabSession.user.name,
            color: collabSession.user.color,
          }
        : undefined,
    [collabSession, session.user.username],
  );

  const { online } = useConnectivity();
  const statusIndicator = useDocsCollabStatusIndicator({
    // As Docs: the footer shows the connection phase and "Saving…" for a pending upload.
    docStatus: collab.docStatus && !isToastDocStatus(collab.docStatus) ? collab.docStatus : "",
    online,
    pendingSync: collab.pendingSync,
    failedSync: collab.failedSync,
    unreachableCount: collab.warningPeers.length,
  });
  // As Docs: the last save's time with a green dot, blue while a change is still on its way.
  const lastEditedTag = detailFooterLastEditedTag({
    lastEdited: formatDocLastEdited(collab.lastSavedAt),
    editedLabel: docsLabels.editedLabel,
    busy: collab.pendingSync && (!online || collab.failedSync),
    busyLabel: collab.failedSync ? docsLabels.pendingSyncFailed : docsLabels.pendingSync,
    sync: collab.pendingSync ? "pending" : collab.lastSavedAt ? "saved" : undefined,
  });
  const showFailedSync = useDocsCollabFailedSync(urls.room);
  const versionHistory = useSheetsVersionHistory({
    versions: collab.versions,
    doc,
    urls,
    readOnly,
  });
  const syncNotice = useSyncRetryNotice({
    id: "sync:sheets-document",
    active: showFailedSync,
    title: docsLabels.syncFailedNotice,
    retryLabel: docsLabels.retrySync,
    onRetry: collab.saveNow,
  });
  const externalWrite = useDocsExternalWritePrompt({
    request: externalWriteRequest,
    ydoc: doc,
    resolveExternalWrite: collab.resolveExternalWrite,
  });

  if (seedError) {
    return (
      <div className="sheets-collab-loading" data-testid="sheets-too-large">
        <CollectionState>{sheetsLabels.tooLargeToOpen}</CollectionState>
      </div>
    );
  }

  if (!doc || !awareness || !collab.joined || collab.awaitingContent || isYcsvEmpty(doc)) {
    return (
      <div className="sheets-collab-loading" data-testid="sheets-loading">
        <CollectionState variant="loading">{sheetsLabels.joining}</CollectionState>
      </div>
    );
  }

  return (
    <>
      <SheetsWorkspace
        doc={doc}
        engine={engine}
        awareness={awareness}
        user={user}
        session={session}
        title={title}
        onRename={onRename}
        onLogout={onLogout}
        onSaveAsYcsv={onSaveAsYcsv}
        onBackToHome={onBackToHome}
        onShare={onShare}
        comments={commentsEnabled ? comments : undefined}
        readOnly={readOnly}
        importReportPath={importReportPath}
        filterKey={urls.room}
        versionHistory={versionHistory}
        // Open and type: the grid has the keyboard at once (not on a phone, see SheetGrid).
        autoFocus
        defaultSettingsOpen={false}
        // In the editor: only who is in the spreadsheet now, not everyone with access.
        headerPeople={
          <DocsCollabPresenceChrome
            variant="header"
            className="sheets-workspace__header-presence"
            peers={presencePeers}
            connectingPeers={collab.connectingPeers}
            warningPeers={collab.warningPeers}
          />
        }
        notice={<NoticeBar label={docsLabels.noticeBarLabel} notices={[syncNotice]} />}
        saveStatus={
          collab.pendingSync ? (collab.failedSync || !online ? "unsaved" : "saving") : "saved"
        }
        footerTags={lastEditedTag}
        footerEnd={<DocsCollabStatusIndicator indicator={statusIndicator} />}
      />
      <DocsConflictDialog
        open={externalWrite.open}
        documentTitle={title}
        busy={externalWrite.busy}
        keepLocalDisabled={externalWrite.keepLocalDisabled}
        labels={docsLabels.externalWriteDialog}
        onKeepLocal={externalWrite.keepLocal}
        onUseServer={externalWrite.useOutside}
      />
    </>
  );
}
