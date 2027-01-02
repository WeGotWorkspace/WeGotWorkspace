import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDocsCollabRoomWake } from "./use-docs-collab-room-wake";
import { resetDocsCollabBackoffForTests } from "./docs-collab-room-backoff";
import { isTransientDocStatus, TRANSIENT_DOC_STATUS_DISMISS_MS } from "./docs-collab-status";
import {
  DEFAULT_DOCS_COLLAB_URLS,
  type DocsCollabUrls,
  type UseDocsCollabOptions,
} from "./docs-collab-types";
import { DEFAULT_DOCS_COLLAB_WIRE } from "./docs-collab-wire";
import { useDocsCollabJoin } from "./use-docs-collab-join";
import { useDocsCollabMesh } from "./use-docs-collab-mesh";
import { useDocsCollabOrphanSave } from "./docs-collab-orphan-save";
import { useDocsCollabReconnect } from "./use-docs-collab-reconnect";
import { useDocsCollabSave } from "./use-docs-collab-save";
import { useDocsCollabSessionRefs } from "./use-docs-collab-session-refs";
import { useDocsCollabTabSync } from "./use-docs-collab-tab-sync";
import { useDocsCollabVersions } from "./use-docs-collab-versions";
import { docsCollabRoomKey } from "@/lib/collab/docs-collab-persistence";
import { holdCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import { collabUploadLockName } from "@/lib/collab/docs-collab-pending-registry";

export {
  DEFAULT_DOCS_COLLAB_URLS,
  type DocsCollabSession,
  type DocsCollabUrls,
  type UseDocsCollabOptions,
} from "./docs-collab-types";
export {
  MESH_ORIGIN,
  BC_TAB_ORIGIN,
  SEED_ORIGIN,
  SERVER_ORIGIN,
  IDB_ORIGIN,
} from "@/lib/collab/docs-collab-utils";
export { resetDocsCollabBackoffForTests };

export function useDocsCollab({
  app = "docs",
  userName,
  username,
  autoJoin = true,
  urls: inputUrls = DEFAULT_DOCS_COLLAB_URLS,
  wire = DEFAULT_DOCS_COLLAB_WIRE,
  seedContent,
  readOnly = false,
}: UseDocsCollabOptions) {
  const urls = useMemo<DocsCollabUrls>(
    () => ({
      ...DEFAULT_DOCS_COLLAB_URLS,
      ...(inputUrls ?? {}),
    }),
    [inputUrls],
  );
  const room = docsCollabRoomKey(urls.room ?? "docs/test-together.md");

  const refs = useDocsCollabSessionRefs(wire, seedContent);
  const [docStatus, setDocStatus] = useState("");
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [pendingSync, setPendingSync] = useState(false);
  const [failedSync, setFailedSync] = useState(false);

  const markDocReadyRef = useRef<() => void>(() => undefined);
  const trySeedFromFileRef = useRef<() => void>(() => undefined);
  const markDocReadyStable = useCallback(() => {
    markDocReadyRef.current();
  }, []);
  const trySeedFromFileStable = useCallback(() => {
    trySeedFromFileRef.current();
  }, []);

  const save = useDocsCollabSave({
    refs,
    room,
    urls,
    setDocStatus,
    setLastSavedAt,
    setPendingSync,
    setFailedSync,
    readOnly,
  });

  const mesh = useDocsCollabMesh({
    refs,
    room,
    urls,
    markDocReady: markDocReadyStable,
    trySeedFromFile: trySeedFromFileStable,
    setDocStatus,
  });

  const joinHook = useDocsCollabJoin({
    app,
    refs,
    room,
    urls,
    userName,
    username,
    mesh,
    save,
    setDocStatus,
    setLastSavedAt,
    setPendingSync,
    setFailedSync,
  });

  markDocReadyRef.current = joinHook.markDocReady;
  refs.rereadServerRef.current = joinHook.mergeServerState;
  trySeedFromFileRef.current = joinHook.trySeedFromFile;

  useDocsCollabTabSync({
    refs,
    room,
    userName,
    joined: joinHook.joined,
    mesh,
    join: joinHook,
    tabSyncRef: refs.tabSyncRef,
  });

  useDocsCollabRoomWake({ refs, room, username, joined: joinHook.joined });
  useDocsCollabOrphanSave({ refs, session: readOnly ? null : joinHook.session, ...save });

  const { join, teardown, session, joined, snapshotPreview } = joinHook;
  const { saveNow, registerMarkdownGetter, onMarkdownChange, scheduleSave, persistToServer } = save;

  const resolveExternalWrite = useCallback(
    async (suppliedMarkdown: string | null) => {
      refs.externalWriteHoldRef.current = false;
      if (suppliedMarkdown !== null) refs.markdownOverrideRef.current = suppliedMarkdown;
      refs.localDirtySinceLastSaveRef.current = true;
      refs.lastSuccessfulSaveSignatureRef.current = null;
      try {
        await persistToServer();
      } catch (error) {
        // The question is still open. Hold every other save until an answer lands.
        refs.externalWriteHoldRef.current = true;
        throw error;
      }
    },
    [persistToServer, refs],
  );

  const joinRef = useRef(join);
  const teardownRef = useRef(teardown);
  joinRef.current = join;
  teardownRef.current = teardown;

  useDocsCollabReconnect({
    refs,
    room,
    urls,
    userName,
    joined: joinHook.joined,
    mesh,
    save,
    join: joinHook,
    setDocStatus,
  });

  useEffect(() => {
    refs.sessionRef.current = session;
  }, [session, refs]);

  // While this editor has the room, a background save (any tab) leaves it alone.
  useEffect(() => {
    const databaseName = session ? refs.persistenceRef.current?.name : undefined;
    if (!databaseName) return;
    return holdCrossTabLock(collabUploadLockName(databaseName));
  }, [refs, session]);

  useEffect(() => {
    if (!isTransientDocStatus(docStatus)) return;
    const statusAtSchedule = docStatus;
    const timer = setTimeout(() => {
      setDocStatus((prev) => (prev === statusAtSchedule ? "" : prev));
    }, TRANSIENT_DOC_STATUS_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [docStatus]);

  useEffect(() => {
    if (autoJoin && userName.trim()) {
      void joinRef.current().catch((error) => {
        console.warn("[docs-collab] join failed", error);
        setDocStatus(error instanceof Error ? error.message : String(error));
      });
    }
    return () => {
      refs.joinGenerationRef.current += 1;
      teardownRef.current();
    };
  }, [autoJoin, room, userName, refs]);

  /** The re-read (spec #2208, The re-read): an app calls it when a push names other text. */
  const rereadServer = useCallback(
    () => joinHook.mergeServerState(refs.authTokenRef.current),
    [joinHook.mergeServerState, refs],
  );

  const versions = useDocsCollabVersions({
    refs,
    room,
    urls,
    session,
    username,
    saveNow,
    rereadServer,
  });

  return {
    session,
    joined,
    status: mesh.status,
    docStatus,
    lastSavedAt,
    peers: mesh.peers,
    connectingPeers: mesh.connectingPeers,
    warningPeers: mesh.warningPeers,
    linkCount: mesh.linkCount,
    pendingSync,
    failedSync,
    snapshotPreview,
    awaitingContent: joinHook.awaitingContent,
    serverTextEmpty: joinHook.serverTextEmpty,
    seedError: joinHook.seedError,
    join,
    connectMeshInBackground: joinHook.connectMeshInBackground,
    saveNow,
    resolveExternalWrite,
    rereadServer,
    scheduleSave,
    registerMarkdownGetter,
    onMarkdownChange,
    /** Version history (Epic #2399): restore and restore notices, as functions and data. */
    versions,
  };
}
