import { useCallback, useEffect, useRef, useState } from "react";
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";
import { docsCollabLabels } from "@/text-editor-core/docs-collab/docs-collab-labels";
import { getConnectivitySnapshot, isFetchNetworkError } from "@/lib/offline/core/browser-online";
import { expectsServerContent, useDocsCollabContentGate } from "./use-docs-collab-content-gate";
import { clearDocsCollabSyncState } from "./docs-collab-sync-registry";
import {
  migrateDocsCollabPathDatabaseToIdentity,
  migrateDocsCollabPendingSaveFromLegacy,
  resolveDocsCollabEditorDatabase,
  type DocsCollabEditorDatabase,
} from "@/lib/collab/docs-collab-persistence";
import { openCollabRoomPersistence } from "@/lib/collab/collab-room-persistence";
import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { isJoinGenerationCurrent, resetSessionRefsForTeardown } from "./docs-collab-join-lifecycle";
import { leaveCollabRoom, rememberCollabRoomJoin } from "./docs-collab-joined-room";
import { lingerDocsCollabMeshSession } from "./docs-collab-mesh-linger";
import { encodeAwarenessBroadcast, encodeUpdateBroadcast } from "./docs-collab-mesh-sync";
import { mayPublishDocumentBearingMeshSync } from "./docs-collab-mesh-hydration";
import {
  markRoomServerFailure,
  markRoomServerSuccess,
  roomServerAllowed,
} from "./docs-collab-room-backoff";
import { fetchYjsSnapshot, loadCollabText } from "@/lib/collab/docs-collab-server-io";
import { replaceDocumentWithExternalText } from "./docs-collab-external-write";
import { decideBootstrapAction, decideMergeAction } from "./docs-collab-snapshot-check";
import { settleMergeAction } from "./docs-collab-merge-settle";
import { EXTERNAL_REPLACE_ORIGIN } from "./docs-collab-text-fields";
import { hasPendingLocalWork } from "./use-docs-collab-session-refs";
import { useDocsCollabTextFields } from "./use-docs-collab-text-fields";
import {
  adoptServerSnapshot,
  decideServerStateAdoption,
  loadBootstrapInParallel,
} from "@/lib/collab/docs-collab-bootstrap";
import { forgetSidecarEtag, rememberSidecarEtag } from "@/lib/collab/docs-collab-etag";
import { settleDocumentGone } from "./docs-collab-gone";
import {
  canSeedFromFile,
  markSeedDoneAfterSnapshot,
  resolveBootstrapSeed,
  shouldApplyImmediateSeed,
} from "./docs-collab-seed";
import {
  DOC_STATUS_CONNECTING,
  DOC_STATUS_LOADED_SHARED_DOCUMENT,
  DOC_STATUS_LOADING_DOCUMENT,
  DOC_STATUS_RESTORED_WORKING_VERSION,
  DOC_STATUS_SNAPSHOT_UNAVAILABLE,
  docStatusAfterJoinFailure,
} from "./docs-collab-status";
import { isCollabDocumentGoneError } from "@/lib/collab/docs-collab-utils";
import type { DocsCollabSession, DocsCollabSessionRefs, DocsCollabUrls } from "./docs-collab-types";
import {
  BC_TAB_ORIGIN,
  collabFormatForUrls,
  colorForName,
  docSignature,
  isRemoteUpdateOrigin,
  isYDocEmpty,
  MESH_ORIGIN,
  SERVER_ORIGIN,
} from "@/lib/collab/docs-collab-utils";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";

type MeshApi = Pick<
  ReturnType<typeof import("./use-docs-collab-mesh").useDocsCollabMesh>,
  | "joinMesh"
  | "refreshMeshUi"
  | "resetMeshUi"
  | "setStatus"
  | "setConnectingPeers"
  | "flushMeshSyncIfHydrated"
>;

type SaveApi = Pick<
  ReturnType<typeof import("./use-docs-collab-save").useDocsCollabSave>,
  "updatePendingState" | "flushPendingSaveIfReady"
>;

function awarenessUser(name: string, username?: string) {
  const login = username?.trim();
  return { name, color: colorForName(name), ...(login ? { username: login } : {}) };
}

type UseDocsCollabJoinOptions = {
  refs: DocsCollabSessionRefs;
  room: string;
  urls: DocsCollabUrls;
  userName: string;
  /** Rides along in awareness so peers colour your avatar as everywhere else. */
  username?: string;
  mesh: MeshApi;
  save: SaveApi;
  setDocStatus: (status: string | ((prev: string) => string)) => void;
  setLastSavedAt: (iso: string | null) => void;
  setPendingSync: (pending: boolean) => void;
  setFailedSync: (failed: boolean) => void;
};

/** Wraps the seed: a throw (too-large file) leaves the doc empty and exposes `seedError`. */
function useGuardedSeed(
  shapeSeedDocument: (ydoc: Y.Doc, markdown: string) => void,
  setAwaitingContent: (awaiting: boolean) => void,
) {
  const [seedError, setSeedError] = useState<Error | null>(null);
  /** Seeds the doc; returns false (and exposes `seedError`) when the seed throws. */
  const seedDocument = useCallback(
    (ydoc: Y.Doc, markdown: string): boolean => {
      try {
        shapeSeedDocument(ydoc, markdown);
        return true;
      } catch (error) {
        setSeedError(error instanceof Error ? error : new Error(String(error)));
        setAwaitingContent(false);
        return false;
      }
    },
    [shapeSeedDocument, setAwaitingContent],
  );
  return { seedError, seedDocument };
}

export function useDocsCollabJoin({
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
}: UseDocsCollabJoinOptions) {
  const {
    joinMesh,
    refreshMeshUi,
    resetMeshUi,
    setStatus,
    setConnectingPeers,
    flushMeshSyncIfHydrated,
  } = mesh;
  const { updatePendingState, flushPendingSaveIfReady } = save;
  const documentFormat = collabFormatForUrls({ room, documentFormat: urls.documentFormat });
  const [session, setSession] = useState<DocsCollabSession | null>(null);
  const [joined, setJoined] = useState(false);
  /** Markdown shown read-only while a failed sidecar must not enter the Y.Doc. */
  const [snapshotPreview, setSnapshotPreview] = useState<string | null>(null);
  /** Read-only while the opened document is empty and its first content is on its way (#2056). */
  const [awaitingContent, setAwaitingContent] = useState(false);
  const [serverTextEmpty, setServerTextEmpty] = useState(false); // read answered, file empty
  const releaseContent = useCallback(() => setAwaitingContent(false), []);
  const meshJoinInFlightRef = useRef<object | null>(null);
  /** The local copy once IndexedDB loaded: only that can be a stale seed (not this session's). */
  const loadedStateRef = useRef<{ ydoc: Y.Doc; stateVector: Map<number, number> } | null>(null);
  const serverJoinStartedRef = useRef(false);
  const shape = useDocsCollabTextFields({ refs, room, urls, documentFormat, loadedStateRef });
  const { seedError, seedDocument } = useGuardedSeed(shape.seedDocument, setAwaitingContent);
  const markDocReady = useCallback(() => {
    // A peer can fill the doc after a failed sidecar already showed the preview.
    setSnapshotPreview(null);
    setAwaitingContent(false);
    if (refs.seedDoneRef.current) return;
    refs.seedDoneRef.current = true;
    flushMeshSyncIfHydrated();
  }, [flushMeshSyncIfHydrated, refs]);

  const trySeedFromFile = useCallback(() => {
    const ydoc = refs.ydocRef.current;
    const meshSession = refs.meshRef.current;
    const markdown = refs.pendingMarkdownRef.current;
    // An outside write is waiting on the person. Seeding the server markdown
    // here would overwrite the unsaved local document before they choose.
    if (refs.externalWriteHoldRef.current) return;
    if (!ydoc || !markdown || refs.seedDoneRef.current) return;
    if (!isYDocEmpty(ydoc)) {
      markDocReady();
      return;
    }

    if (
      meshSession &&
      !canSeedFromFile(meshSession, meshSession.getMyId(), meshSession.getPeerIds())
    )
      return;

    if (!seedDocument(ydoc, markdown)) return;
    markDocReady();
    setDocStatus(DOC_STATUS_LOADED_SHARED_DOCUMENT);
  }, [markDocReady, refs, seedDocument, setDocStatus]);

  const teardown = useCallback(() => {
    const awareness = refs.awarenessRef.current;
    if (awareness) {
      awarenessProtocol.removeAwarenessStates(awareness, [awareness.clientID], "teardown");
    }
    if (refs.seedTimerRef.current) clearTimeout(refs.seedTimerRef.current);
    const meshSession = refs.meshRef.current;
    refs.meshRef.current = null;
    meshJoinInFlightRef.current = null;
    serverJoinStartedRef.current = false;
    // Park the mesh instead of leaving: returning to this room within the
    // grace resumes the live session (joinMesh); expiry performs the leave.
    if (meshSession) lingerDocsCollabMeshSession(room, meshSession);
    leaveCollabRoom(refs.persistenceRef.current, refs.saveTimerRef, { room, urls });
    refs.persistenceRef.current = null;
    refs.ydocRef.current = null;
    loadedStateRef.current = null;
    refs.awarenessRef.current = null;
    resetSessionRefsForTeardown(refs);
    clearDocsCollabSyncState(room);
    // The sidecar may move on while the room is parked; re-learn it on rejoin.
    forgetSidecarEtag(room);
    refs.sessionRef.current = null;
    setSession(null);
    setJoined(false);
    setSnapshotPreview(null);
    setAwaitingContent(false);
    resetMeshUi();
    setDocStatus("");
    setLastSavedAt(null);
    setPendingSync(false);
    setFailedSync(false);
  }, [refs, room, urls, setDocStatus, setFailedSync, setLastSavedAt, setPendingSync, resetMeshUi]);

  useEffect(() => {
    // pagehide also runs when the page enters the back/forward cache. Keep the
    // cursor we clear so a persisted pageshow can put it back. A real teardown
    // nulls the awareness ref and drops this listener, so that path stays gone.
    let parked: {
      awareness: awarenessProtocol.Awareness;
      state: NonNullable<ReturnType<awarenessProtocol.Awareness["getLocalState"]>>;
    } | null = null;
    const onPageHide = () => {
      const awareness = refs.awarenessRef.current;
      if (!awareness) return;
      const state = awareness.getLocalState();
      if (state !== null) parked = { awareness, state };
      awarenessProtocol.removeAwarenessStates(awareness, [awareness.clientID], "teardown");
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !parked) return;
      const saved = parked;
      parked = null;
      if (refs.awarenessRef.current !== saved.awareness) return;
      saved.awareness.setLocalState(saved.state);
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      parked = null;
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [refs]);

  const mergeServerState = useCallback(
    async (authToken: string | undefined): Promise<boolean> => {
      const ydoc = refs.ydocRef.current;
      if (!ydoc) return false;
      const textFieldsMerged = await shape.mergeTextFields(ydoc, authToken);
      if (textFieldsMerged !== null) return textFieldsMerged;
      const snapshot = await fetchYjsSnapshot(urls.yjsUrl, authToken);
      rememberSidecarEtag(room, snapshot.etag);
      if (!snapshot.update) return false;
      const { action, readText } = await decideMergeAction(snapshot, snapshot.update, {
        documentUrl: urls.documentUrl,
        authToken,
        format: documentFormat,
        pendingLocalWork: hasPendingLocalWork(refs),
      });
      const merged = await settleMergeAction({
        action,
        readText,
        ydoc,
        update: snapshot.update,
        refs,
        urls,
        format: documentFormat,
        updatePendingState,
      });
      if (merged) setSnapshotPreview(null);
      return merged;
    },
    [documentFormat, refs, room, shape, updatePendingState, urls],
  );

  const applyServerBootstrap = useCallback(
    async (generation: number, authToken: string | undefined) => {
      const ydoc = refs.ydocRef.current;
      if (!ydoc || !isJoinGenerationCurrent(generation, refs.joinGenerationRef)) return;

      let loadedTitle: string | null = null;
      let loadedEtag: string | null = null;
      const load = await loadBootstrapInParallel({
        loadMarkdown: async () => {
          const text = await loadCollabText(urls.documentUrl, authToken);
          loadedTitle = text.title;
          loadedEtag = text.etag ?? null;
          shape.noteServed(text);
          return text.markdown;
        },
        fetchSnapshot: () => fetchYjsSnapshot(urls.yjsUrl, authToken),
        // Teardown drops the doc it is loading into; stop retrying then.
        isCurrent: () =>
          isJoinGenerationCurrent(generation, refs.joinGenerationRef) &&
          refs.ydocRef.current === ydoc,
        onAttemptFailed: () => markRoomServerFailure(room),
      });
      if (!isJoinGenerationCurrent(generation, refs.joinGenerationRef)) return;

      setServerTextEmpty(!load.markdownError && load.markdown.length === 0);
      if (load.markdownError) {
        // A stale text read is not a choice screen. The snapshot still merges.
        console.warn("[docs-collab] markdown load failed", load.markdownError);
      }

      const snapshot = load.snapshot;
      // C7: the snapshot state is unknown, so seeding would risk a second copy.
      // The room is already in backoff via onAttemptFailed; the reconnect path
      // retries the sidecar once that backoff allows it. Markdown stays a
      // read-only preview and is not written into the Y.Doc.
      if (snapshot.kind === "failed") setAwaitingContent(false);
      if (snapshot.kind === "failed" && isCollabDocumentGoneError(snapshot.error)) {
        settleDocumentGone(refs, urls, setDocStatus);
        return;
      }

      if (snapshot.kind === "failed") {
        console.warn("[docs-collab] yjs load failed", snapshot.error);
        const markdown = load.markdown;
        refs.lastKnownMarkdownRef.current = markdown;
        refs.pendingMarkdownRef.current = "";
        setSnapshotPreview(markdown.trim() ? markdown : null);
        setDocStatus(DOC_STATUS_SNAPSHOT_UNAVAILABLE);
        return;
      }

      let settlement: "adopted" | "rebuilt" | "replaced" | "prompted" | "other" = "other";
      let restoredLocalState = false;
      let keptLocalEdits = false;
      const textFieldsSettled = shape.settleBootstrap(ydoc, load);
      if (textFieldsSettled) ({ settlement, keptLocalEdits } = textFieldsSettled);
      else if (snapshot.kind === "snapshot") {
        const action = decideBootstrapAction(snapshot, load, loadedTitle, loadedEtag, {
          format: documentFormat,
          pendingLocalWork: hasPendingLocalWork(refs),
        });
        rememberSidecarEtag(room, snapshot.etag);
        if (action !== "adopt") refs.externalWriteSeenRef.current = loadedEtag;
        if (action === "prompt") {
          refs.externalWriteHoldRef.current = true;
          urls.onExternalWrite?.({
            markdown: load.markdown,
            title: loadedTitle,
            serverState: snapshot.update,
          });
          settlement = "prompted";
        } else if (action === "rebuild") {
          replaceDocumentWithExternalText(
            ydoc,
            load.markdown,
            loadedTitle,
            documentFormat,
            snapshot.update,
          );
          refs.markdownOverrideRef.current = load.markdown;
          refs.externalWriteHoldRef.current = false;
          refs.seedDoneRef.current = true;
          settlement = "rebuilt";
        } else {
          const adoption = decideServerStateAdoption({
            hasServerSnapshot: true,
            pendingServerSave: refs.pendingServerSaveRef.current,
          });
          // Edits made in this tab before the snapshot landed survive the
          // adoption below and still have to reach the server.
          keptLocalEdits = refs.localDirtySinceLastSaveRef.current;
          if (adoption === "adopt-server") {
            // No local load for this doc means nothing in it can be a stale seed.
            const loaded = loadedStateRef.current;
            restoredLocalState = adoptServerSnapshot(
              ydoc,
              snapshot.update,
              SERVER_ORIGIN,
              loaded?.ydoc === ydoc ? loaded.stateVector : new Map(),
              // The shared local copy holds other tabs' unsaved typing (#1722).
              { keepUnsavedEdits: true },
            );
          } else {
            Y.applyUpdate(ydoc, snapshot.update, SERVER_ORIGIN);
            restoredLocalState = true;
          }
          if (markSeedDoneAfterSnapshot(ydoc)) {
            refs.seedDoneRef.current = true;
          }
          settlement = "adopted";
        }
      } else if (snapshot.kind === "absent") {
        rememberSidecarEtag(room, null);
        // Edits made before the server answered (offline, on the cached text)
        // are not on the server either, also when they emptied the document.
        keptLocalEdits = refs.localDirtySinceLastSaveRef.current;
      }

      const hadSnapshot = snapshot.kind === "snapshot";
      const markdown = load.markdown;
      if (hadSnapshot || markdown) {
        markRoomServerSuccess(room);
      }

      const seed = resolveBootstrapSeed(markdown, refs.seedContentRef.current);
      // The prompt keeps the local document. Queueing the server markdown
      // would let a later mesh seed replace that document.
      refs.pendingMarkdownRef.current = settlement === "prompted" ? "" : seed;
      refs.lastKnownMarkdownRef.current = settlement === "prompted" ? "" : markdown;
      if (settlement === "rebuilt" || keptLocalEdits) {
        refs.localDirtySinceLastSaveRef.current = true;
        refs.lastSuccessfulSaveSignatureRef.current = null;
        await updatePendingState(true, false);
      } else if (settlement !== "prompted") {
        refs.lastSuccessfulSaveSignatureRef.current = docSignature(markdown, ydoc);
        refs.localDirtySinceLastSaveRef.current = false;
      }

      // An empty document the person emptied is not one that never loaded.
      if (
        settlement !== "prompted" &&
        !keptLocalEdits &&
        !refs.seedDoneRef.current &&
        isYDocEmpty(ydoc)
      ) {
        const meshSession = refs.meshRef.current;
        if (shouldApplyImmediateSeed(meshSession, ydoc, refs.seedDoneRef.current, seed)) {
          if (seedDocument(ydoc, seed)) {
            markDocReady();
            setDocStatus(DOC_STATUS_LOADED_SHARED_DOCUMENT);
          }
        } else if (meshSession && meshSession.getPeerIds().length > 0) {
          // A peer's copy or a later seed fills it; the gate waits for that.
          const tick = () => trySeedFromFile();
          refs.seedTimerRef.current = setTimeout(tick, 1000);
          setTimeout(tick, 3000);
        }
      } else if (settlement === "rebuilt" || settlement === "replaced") {
        setDocStatus(DOC_STATUS_LOADED_SHARED_DOCUMENT);
      } else if (hadSnapshot && settlement === "adopted" && restoredLocalState) {
        setDocStatus(DOC_STATUS_RESTORED_WORKING_VERSION);
      } else if (hadSnapshot && settlement === "adopted") {
        // A plain open: the local copy already matched the server.
        setDocStatus((prev) => (prev === DOC_STATUS_LOADING_DOCUMENT ? "" : prev));
      }

      if (!isYDocEmpty(ydoc) || !seed || !refs.meshRef.current?.getPeerIds().length) {
        setAwaitingContent(false);
      }
      flushMeshSyncIfHydrated();
    },
    [
      flushMeshSyncIfHydrated,
      markDocReady,
      refs,
      seedDocument,
      shape,
      updatePendingState,
      room,
      setDocStatus,
      trySeedFromFile,
      urls,
    ],
  );

  const connectMeshInBackground = useCallback(
    async (generation: number, name: string, authToken: string) => {
      if (refs.meshRef.current || meshJoinInFlightRef.current) return;
      const token = {};
      meshJoinInFlightRef.current = token;
      const isCurrent = () => isJoinGenerationCurrent(generation, refs.joinGenerationRef);
      setDocStatus((prev) => prev || DOC_STATUS_CONNECTING);
      setStatus(docsCollabLabels.statusConnecting);
      try {
        const meshPeers = await joinMesh(name, authToken, isCurrent);
        if (meshPeers === null || !isCurrent()) return;
        setConnectingPeers(meshPeers);
        refreshMeshUi();
        setDocStatus((prev) => (prev === DOC_STATUS_CONNECTING ? "" : prev));
        trySeedFromFile();
      } catch (error) {
        if (!isCurrent()) return;
        markRoomServerFailure(room);
        console.warn("[docs-collab] mesh join failed", error);
        setDocStatus((prev) => docStatusAfterJoinFailure(prev, error));
      } finally {
        if (meshJoinInFlightRef.current === token) meshJoinInFlightRef.current = null;
      }
    },
    [
      joinMesh,
      refs,
      refreshMeshUi,
      room,
      setConnectingPeers,
      setDocStatus,
      setStatus,
      trySeedFromFile,
    ],
  );

  const finishAuthenticatedJoin = useCallback(
    async (generation: number, name: string, authToken: string) => {
      if (serverJoinStartedRef.current && refs.authTokenRef.current === authToken) return;
      serverJoinStartedRef.current = true;
      refs.authTokenRef.current = authToken;
      await applyServerBootstrap(generation, authToken);
      if (!isJoinGenerationCurrent(generation, refs.joinGenerationRef)) return;
      if (refs.tabSyncRef.current?.isMeshLeader()) {
        await connectMeshInBackground(generation, name, authToken);
      }
      flushPendingSaveIfReady();
    },
    [applyServerBootstrap, connectMeshInBackground, flushPendingSaveIfReady, refs],
  );

  const join = useCallback(async () => {
    if (refs.joinedRoomRef.current === room && refs.sessionRef.current) return;
    const generation = ++refs.joinGenerationRef.current;
    const name = userName.trim();
    if (!name) {
      setStatus("Enter a display name");
      return;
    }
    teardown();

    const online = getConnectivitySnapshot();
    // A room without a server id yet (offline-created note) is a local draft:
    // the server has nothing to load, join, or save until the id is remapped.
    const allowServerRequests = online && roomServerAllowed(room) && !urls.roomNotPersistent;
    refs.seedDoneRef.current = false;
    setDocStatus("");

    const ydoc = new Y.Doc();
    refs.ydocRef.current = ydoc;
    shape.prepareDoc(ydoc);
    // An external account keeps no copy on the device: its room lives in memory (#2840 chunk F).
    const inMemory = isExternalAccount();
    const database: DocsCollabEditorDatabase = inMemory
      ? { name: `memory:${room}`, room, nodeId: urls.nodeId, release: () => undefined }
      : await resolveDocsCollabEditorDatabase(room, urls.nodeId);
    if (!isJoinGenerationCurrent(generation, refs.joinGenerationRef)) {
      database.release();
      if (refs.ydocRef.current === ydoc) refs.ydocRef.current = null;
      ydoc.destroy();
      return;
    }
    const persistence = openCollabRoomPersistence(database.name, ydoc);
    refs.persistenceRef.current = persistence;
    rememberCollabRoomJoin(persistence, { room, urls }, database.release);

    const authTokenPromise = allowServerRequests
      ? refs.wireRef.current
          .fetchAuthToken({
            authToken: urls.authToken,
            authTokenUrl: urls.authTokenUrl,
            authUser: urls.authUser,
            authPassword: urls.authPassword,
          })
          .catch((error) => {
            markRoomServerFailure(room);
            if (online && !isFetchNetworkError(error)) throw error;
            console.warn("[docs-collab] auth unavailable, continuing with local cache", error);
            return undefined;
          })
      : Promise.resolve(undefined);

    await persistence.whenSynced;
    if (!isJoinGenerationCurrent(generation, refs.joinGenerationRef)) return;

    // By id, the path-keyed copy moves over unless another tab still has it open.
    if (inMemory) {
      // Nothing on the device to migrate from.
    } else if (database.nodeId) await migrateDocsCollabPathDatabaseToIdentity(room, persistence);
    else await migrateDocsCollabPendingSaveFromLegacy(room, persistence);

    loadedStateRef.current = {
      ydoc,
      stateVector: Y.decodeStateVector(Y.encodeStateVector(ydoc)),
    };

    const pendingSave = await persistence.get(PENDING_SERVER_SAVE_KEY);
    if (pendingSave) {
      await updatePendingState(true, false);
    }

    const awareness = new awarenessProtocol.Awareness(ydoc);
    refs.awarenessRef.current = awareness;
    const user = awarenessUser(name, username);
    awareness.setLocalStateField("user", user);
    // Typing into an empty document before its content lands loses keys (#2056).
    setAwaitingContent(online && expectsServerContent(urls) && isYDocEmpty(ydoc));
    setSession({ ydoc, awareness, user });

    ydoc.on("update", (update, origin) => {
      if (isRemoteUpdateOrigin(origin, refs.persistenceRef.current)) return;
      // A text-fields replacement is published but is not this person's work (#2208).
      if (origin !== EXTERNAL_REPLACE_ORIGIN) refs.localDirtySinceLastSaveRef.current = true;
      const encoded = encodeUpdateBroadcast(update);
      const tabSync = refs.tabSyncRef.current;
      const mayMeshPublish = mayPublishDocumentBearingMeshSync(ydoc, refs.seedDoneRef.current);
      if (tabSync) {
        tabSync.onLocalSync(encoded);
        if (tabSync.isMeshLeader() && mayMeshPublish) {
          refs.meshRef.current?.noteLocalUpdate(update);
        }
        return;
      }
      if (!mayMeshPublish) return;
      refs.meshRef.current?.noteLocalUpdate(update);
      refs.meshRef.current?.broadcast({ type: "sync", u: encoded });
    });

    awareness.on(
      "update",
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        if (origin === MESH_ORIGIN || origin === BC_TAB_ORIGIN) return;
        const changed = added.concat(updated, removed);
        const encoded = encodeAwarenessBroadcast(awareness, changed);
        const tabSync = refs.tabSyncRef.current;
        if (tabSync) {
          tabSync.onLocalAwareness(encoded);
          return;
        }
        refs.meshRef.current?.broadcast({ type: "awareness", u: encoded });
      },
    );

    refs.joinedRoomRef.current = room;
    setJoined(true);

    if (!online || !allowServerRequests) {
      if (!refs.seedDoneRef.current && isYDocEmpty(ydoc) && refs.seedContentRef.current) {
        if (seedDocument(ydoc, refs.seedContentRef.current)) markDocReady();
      }
      setStatus("Editing offline");
      if (urls.roomNotPersistent && online) setDocStatus("");
      else setDocStatus(online ? "Server unavailable, using local draft" : "Editing offline");
      void authTokenPromise.then((token) => {
        if (!isJoinGenerationCurrent(generation, refs.joinGenerationRef)) return;
        refs.authTokenRef.current = token;
      });
      return;
    }

    setDocStatus(DOC_STATUS_LOADING_DOCUMENT);

    void (async () => {
      let authToken: string | undefined;
      try {
        authToken = await authTokenPromise;
      } catch (error) {
        if (!isJoinGenerationCurrent(generation, refs.joinGenerationRef)) return;
        setDocStatus(error instanceof Error ? error.message : String(error));
        return;
      }
      if (!isJoinGenerationCurrent(generation, refs.joinGenerationRef)) return;
      if (!authToken) {
        // Token may still be hydrating (docs-app race): never GET/PUT unauthenticated;
        // finishAuthenticatedJoin runs when urls.authToken arrives.
        return;
      }
      await finishAuthenticatedJoin(generation, name, authToken);
    })();
  }, [
    finishAuthenticatedJoin,
    markDocReady,
    refs,
    room,
    seedDocument,
    shape,
    setDocStatus,
    setStatus,
    teardown,
    updatePendingState,
    urls.authPassword,
    urls.authToken,
    urls.authTokenUrl,
    urls.authUser,
    urls.nodeId,
    urls.roomNotPersistent,
    userName,
    username,
  ]);

  useEffect(() => {
    if (!joined) return;
    const token = urls.authToken?.trim();
    if (!token) return;
    if (serverJoinStartedRef.current) return;
    if (refs.joinedRoomRef.current !== room) return;
    if (!getConnectivitySnapshot() || !roomServerAllowed(room)) return;
    if (urls.roomNotPersistent) return;
    const name = userName.trim();
    if (!name) return;
    const generation = refs.joinGenerationRef.current;
    void finishAuthenticatedJoin(generation, name, token).catch((error) => {
      console.warn("[docs-collab] delayed auth join failed", error);
    });
  }, [
    finishAuthenticatedJoin,
    joined,
    refs,
    room,
    urls.authToken,
    urls.roomNotPersistent,
    userName,
  ]);

  useDocsCollabContentGate(session?.ydoc, awaitingContent, releaseContent, urls);

  return {
    session,
    joined,
    snapshotPreview,
    awaitingContent,
    serverTextEmpty,
    seedError,
    join,
    teardown,
    markDocReady,
    trySeedFromFile,
    mergeServerState,
    applyServerBootstrap,
    connectMeshInBackground,
    setSession,
    setJoined,
  };
}
