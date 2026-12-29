import { isExternalWriteRefusal } from "@/lib/collab/docs-collab-utils";
import { useCallback, useEffect, useRef } from "react";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { isWipedCollabPersistence } from "@/lib/collab/collab-room-persistence";
import { docsCollabLabels } from "@/text-editor-core/docs-collab/docs-collab-labels";
import { useOnReconnect } from "@/hooks/use-connectivity";
import {
  wgwAwaitSessionRefreshForReconnect,
  wgwEnsureFreshAccessToken,
  wgwHasAuthenticatedSession,
} from "@/lib/api/wgw/http";
import { isServerUnreachableError } from "@/lib/offline/core/browser-online";
import { isReconnectGenerationCurrent } from "./docs-collab-join-lifecycle";
import {
  markRoomServerFailure,
  markRoomServerSuccess,
  roomServerAllowed,
} from "./docs-collab-room-backoff";
import type { DocsCollabSessionRefs, DocsCollabUrls } from "./docs-collab-types";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";

type MeshApi = Pick<
  ReturnType<typeof import("./use-docs-collab-mesh").useDocsCollabMesh>,
  "joinMesh" | "refreshMeshUi" | "setStatus" | "setConnectingPeers"
>;

type SaveApi = Pick<
  ReturnType<typeof import("./use-docs-collab-save").useDocsCollabSave>,
  "persistToServer" | "flushPendingSaveIfReady"
>;

type JoinApi = Pick<
  ReturnType<typeof import("./use-docs-collab-join").useDocsCollabJoin>,
  "trySeedFromFile" | "mergeServerState"
>;

type UseDocsCollabReconnectOptions = {
  refs: DocsCollabSessionRefs;
  room: string;
  urls: DocsCollabUrls;
  userName: string;
  joined: boolean;
  mesh: MeshApi;
  save: SaveApi;
  join: JoinApi;
  setDocStatus: (status: string | ((prev: string) => string)) => void;
};

export function useDocsCollabReconnect({
  refs,
  room,
  urls,
  userName,
  joined,
  mesh,
  save,
  join,
  setDocStatus,
}: UseDocsCollabReconnectOptions) {
  const { joinMesh, refreshMeshUi, setStatus, setConnectingPeers } = mesh;
  const { persistToServer, flushPendingSaveIfReady } = save;
  const { trySeedFromFile, mergeServerState } = join;

  const resolveAuthTokenForReconnect = useCallback(async (): Promise<string | undefined> => {
    refs.authTokenRef.current = undefined;
    try {
      if (wgwHasAuthenticatedSession()) {
        await wgwAwaitSessionRefreshForReconnect();
        try {
          const freshToken = await wgwEnsureFreshAccessToken();
          if (freshToken?.trim()) {
            refs.authTokenRef.current = freshToken;
            return freshToken;
          }
        } catch {
          // Fall back to wire auth when WGW session refresh is unavailable.
        }
      }
      const token = await refs.wireRef.current.fetchAuthToken({
        authToken: urls.authToken,
        authTokenUrl: urls.authTokenUrl,
        authUser: urls.authUser,
        authPassword: urls.authPassword,
      });
      refs.authTokenRef.current = token;
      return token;
    } catch (error) {
      markRoomServerFailure(room);
      if (!isServerUnreachableError(error)) {
        console.warn("[docs-collab] auth unavailable on reconnect", error);
      }
      return undefined;
    }
  }, [refs, room, urls.authPassword, urls.authToken, urls.authTokenUrl, urls.authUser]);

  const restartMeshAfterReconnect = useCallback(
    async (generation: number, authToken: string): Promise<void> => {
      const tabSync = refs.tabSyncRef.current;
      if (tabSync && !tabSync.isMeshLeader()) return;
      const name = userName.trim();
      if (!name) return;

      const existingMesh = refs.meshRef.current;
      refs.meshRef.current = null;
      if (existingMesh) await existingMesh.leave();
      if (!isReconnectGenerationCurrent(generation, refs.reconnectGenerationRef)) return;

      const isCurrent = () => isReconnectGenerationCurrent(generation, refs.reconnectGenerationRef);
      setStatus(docsCollabLabels.statusConnecting);
      const meshPeers = await joinMesh(name, authToken, isCurrent);
      if (meshPeers === null || !isCurrent()) return;
      setConnectingPeers(meshPeers);
      refreshMeshUi();
      trySeedFromFile();
    },
    [joinMesh, refs, refreshMeshUi, setConnectingPeers, setStatus, trySeedFromFile, userName],
  );

  const handleReconnect = useCallback(async () => {
    if (refs.reconnectInFlightRef.current) return;
    const generation = ++refs.reconnectGenerationRef.current;
    const ydoc = refs.ydocRef.current;
    const persistence = refs.persistenceRef.current;
    if (!ydoc || !persistence || !joined) return;
    if (readLoggedOutMarker() || isWipedCollabPersistence(persistence)) return;
    // A local draft room (no server id yet) has no mesh or server state to rejoin.
    if (urls.roomNotPersistent) return;
    refs.reconnectInFlightRef.current = true;
    // A 404 stays terminal. A 403 lifts here, so an editor downgraded to view can save again once the ACL is restored. A member who lost read access gets a 404 and stays stopped until a reload.
    if (refs.saveTerminalKindRef.current === "forbidden") {
      refs.saveTerminalKindRef.current = null;
      refs.saveRetryMsRef.current = 0;
      refs.nextSaveAttemptAtRef.current = 0;
    }

    if (refs.nextSaveAttemptAtRef.current !== Number.POSITIVE_INFINITY) {
      setDocStatus("Reconnecting…");
    }
    const allowServerRequests = roomServerAllowed(room);

    try {
      const authToken = await resolveAuthTokenForReconnect();
      if (!isReconnectGenerationCurrent(generation, refs.reconnectGenerationRef)) return;

      if (authToken) {
        await restartMeshAfterReconnect(generation, authToken);
        if (!isReconnectGenerationCurrent(generation, refs.reconnectGenerationRef)) return;
      }

      if (allowServerRequests) {
        await mergeServerState(authToken);
        markRoomServerSuccess(room);
        if (!isReconnectGenerationCurrent(generation, refs.reconnectGenerationRef)) return;
        if (refs.externalWriteHoldRef.current) {
          setDocStatus((prev) => (prev === "Reconnecting…" ? "" : prev));
          return;
        }

        const pendingSave = await persistence.get(PENDING_SERVER_SAVE_KEY);
        if (refs.nextSaveAttemptAtRef.current === Number.POSITIVE_INFINITY) {
          setDocStatus((prev) => (prev === "Reconnecting…" ? "" : prev));
          return;
        }
        // Unsaved edits are saved, flag or not: one made offline that ended
        // on the last known text left no flag behind.
        if (
          pendingSave ||
          refs.pendingServerSaveRef.current ||
          refs.localDirtySinceLastSaveRef.current
        ) {
          await persistToServer();
        } else {
          setDocStatus((prev) => (prev === "Reconnecting…" ? "" : prev));
        }
        flushPendingSaveIfReady();
      } else {
        setDocStatus((prev) => (prev === "Reconnecting…" ? "" : prev));
      }
    } catch (error) {
      // The save hook already asked the person; the server answered fine.
      if (isExternalWriteRefusal(error)) {
        setDocStatus((prev) => (prev === "Reconnecting…" ? "" : prev));
        return;
      }
      markRoomServerFailure(room);
      console.warn("[docs-collab] reconnect failed", error);
      setDocStatus(error instanceof Error ? error.message : String(error));
    } finally {
      refs.reconnectInFlightRef.current = false;
    }
  }, [
    flushPendingSaveIfReady,
    joined,
    mergeServerState,
    persistToServer,
    refs,
    resolveAuthTokenForReconnect,
    restartMeshAfterReconnect,
    room,
    setDocStatus,
    urls.roomNotPersistent,
  ]);

  useOnReconnect(() => {
    if (refs.sessionRef.current) void handleReconnect();
  });

  // A local-only room became a server room (its note's create landed): join
  // the server like a reconnect does, and save what was typed meanwhile.
  const wasLocalOnlyRef = useRef(urls.roomNotPersistent === true);
  useEffect(() => {
    const wasLocalOnly = wasLocalOnlyRef.current;
    wasLocalOnlyRef.current = urls.roomNotPersistent === true;
    if (wasLocalOnly && !urls.roomNotPersistent && refs.sessionRef.current) {
      void handleReconnect();
    }
  }, [handleReconnect, refs, urls.roomNotPersistent]);

  return { handleReconnect };
}
