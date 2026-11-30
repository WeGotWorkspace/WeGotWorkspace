import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  docsApiPathFromSearch,
  docsSearchFromApiPath,
  docsSearchFromNodeId,
  type DocsRouteSearch,
  type FileAppRoute,
} from "@/lib/files/docs-route-search";
import {
  createDocsLocatorDeps,
  fallbackForMissingDocsId,
  justLocatedDocsPath,
  knownDocsPath,
  locateDocsById,
  locateDocsByPath,
  rememberDocsLocation,
  type DocsLocatorDeps,
} from "@/docs-core/src/docs-document-locator";

export type DocsRouteDocument =
  | { status: "home" }
  | { status: "resolving"; nodeId?: string }
  | { status: "ready"; path: string; nodeId?: string }
  | { status: "not-found"; nodeId: string; offline: boolean };

type IdState =
  | { id: string; status: "ready"; path: string }
  | { id: string; status: "not-found"; offline: boolean };

type Options = {
  search: DocsRouteSearch;
  /** Signed-in live session. Guests and mock mode have no id endpoint. */
  canResolve: boolean;
  username: string | null | undefined;
  /** Bumped on reconnect / inbound refresh: re-check where the open Doc lives. */
  refreshKey: number;
  /**
   * A queued offline create or rename owns the `?file=` path, or the first
   * pull after being offline has not told yet whether the file moved (#1563).
   * The file the server has at that path may be another one, so the link
   * stays open by path and is not swapped for an id until this clears.
   */
  holdPathLookup?: boolean;
  deps?: DocsLocatorDeps;
  /** The app route the `?id=` / `?file=` swaps navigate on. Default Docs. */
  route?: FileAppRoute;
};

/**
 * Where the server's path for `id` leads once this device's queued renames
 * land (#1563). The server answer predates them: an editor that followed a
 * rename made offline in another tab would otherwise jump back to the old
 * name on reconnect or reload, while its text already lives at the new one.
 * Remembers and records the answer.
 */
async function pathAfterQueuedRenames(
  id: string,
  serverPath: string,
  locator: DocsLocatorDeps,
): Promise<string> {
  const queued = await locator.queuedRenameTarget(serverPath).catch(() => null);
  const path = queued ?? serverPath;
  rememberDocsLocation(id, path);
  // The server's answer was recorded on the way; record where the queue leads instead.
  if (queued) await locator.recordLocation(id, queued).catch(() => {});
  return path;
}

/**
 * Route search → the Doc to open (#1751). `?id=` resolves to the current path,
 * and is re-checked on `refreshKey` and when the tab is shown again, so a rename
 * elsewhere moves the editor to the new path. `?file=` waits for its id and is
 * replaced by `?id=`: the editor's local copy is keyed by id, so opening on the
 * path first would leave typed text behind after a rename. Without an id
 * (offline, unknown file) it opens by path. An id the server no longer finds
 * opens the file that replaced it, or its last known path so the editor's
 * "no longer available" flow keeps the local copy; "not found" is only for
 * an id this device never opened.
 */
export function useDocsRouteDocument({
  search,
  canResolve,
  username,
  refreshKey,
  holdPathLookup = false,
  deps,
  route = "/docs",
}: Options) {
  const navigate = useNavigate();
  const locator = useMemo(() => deps ?? createDocsLocatorDeps(username), [deps, username]);
  const id = search.id;
  const filePath = id ? null : docsApiPathFromSearch(search.file);
  const [idState, setIdState] = useState<IdState | null>(null);
  /** A `?file=` link whose id could not be found: open it by path. */
  const [pathOnly, setPathOnly] = useState<string | null>(null);
  const [recheck, setRecheck] = useState(0);
  /** The id the lookup effect last ran for: its first run may reuse a fresh answer. */
  const checkedIdRef = useRef<string | null>(null);
  /** The id whose editor is mounted now. */
  const openNodeIdRef = useRef<string | null>(null);
  /** The path the editor has open now. */
  const openPathRef = useRef<string | null>(null);

  useEffect(() => {
    if (!id) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") setRecheck((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    if (!canResolve) {
      setIdState({ id, status: "not-found", offline: false });
      return;
    }
    const firstForId = checkedIdRef.current !== id;
    checkedIdRef.current = id;
    const fresh = firstForId ? justLocatedDocsPath(id) : undefined;
    if (fresh) {
      setIdState({ id, status: "ready", path: fresh });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const result = await locateDocsById(id, locator, signal);
      if (signal.aborted) return;
      if (result.kind === "found") {
        const path = await pathAfterQueuedRenames(id, result.path, locator);
        if (signal.aborted) return;
        setIdState({ id, status: "ready", path });
        return;
      }
      // Once open, a Doc that is gone or unreachable stays mounted: the
      // editor's own "document gone" flow keeps the local copy.
      if (openNodeIdRef.current === id) return;
      if (result.kind === "unknown") {
        const known = knownDocsPath(id);
        setIdState(
          known ? { id, status: "ready", path: known } : { id, status: "not-found", offline: true },
        );
        return;
      }
      const fallback = await fallbackForMissingDocsId(id, locator, signal);
      if (signal.aborted) return;
      if (fallback.kind === "replaced") {
        rememberDocsLocation(fallback.id, fallback.path);
        void navigate({ to: route, search: docsSearchFromNodeId(fallback.id), replace: true });
        return;
      }
      setIdState(
        fallback.kind === "last-known"
          ? { id, status: "ready", path: fallback.path }
          : { id, status: "not-found", offline: false },
      );
    })().catch(() => {});
    return () => controller.abort();
  }, [canResolve, id, locator, navigate, recheck, refreshKey, route]);

  useEffect(() => {
    if (id || !filePath || !canResolve) return;
    if (holdPathLookup) {
      setPathOnly(filePath);
      return;
    }
    const controller = new AbortController();
    // A queued write may own the path although nothing holds the lookup yet (a
    // fresh load): ask the queue first, and stay off the network if it cannot answer.
    void locator
      .ownedByQueuedWrite(filePath)
      .then((owned) => {
        if (controller.signal.aborted) return undefined;
        if (owned) {
          setPathOnly(filePath);
          return undefined;
        }
        return locateDocsByPath(filePath, locator, controller.signal);
      })
      .then((result) => {
        if (!result || controller.signal.aborted) return;
        if (result.kind !== "found") {
          setPathOnly(filePath);
          return;
        }
        rememberDocsLocation(result.id, result.path);
        void navigate({ to: route, search: docsSearchFromNodeId(result.id), replace: true });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [canResolve, filePath, holdPathLookup, id, locator, navigate, refreshKey, route]);

  /** The open Doc now lives at `path` (renamed inside Docs). */
  const followPath = useCallback(
    async (path: string) => {
      if (id) {
        rememberDocsLocation(id, path);
        // Persist id ↔ path so the remounted editor keeps the id-keyed database.
        await locator.recordLocation(id, path).catch(() => {});
        setIdState({ id, status: "ready", path });
        return;
      }
      void navigate({ to: route, search: docsSearchFromApiPath(path) });
    },
    [id, locator, navigate, route],
  );

  const retry = useCallback(() => setRecheck((n) => n + 1), []);

  /**
   * A save to the open path was refused as gone. `true` when the id lives
   * elsewhere now and the editor moves there; `false` when it is really gone.
   */
  const relocate = useCallback(async (): Promise<boolean> => {
    if (!id || !canResolve) return false;
    const result = await locateDocsById(id, locator).catch(() => null);
    if (result?.kind !== "found") return false;
    const path = await pathAfterQueuedRenames(id, result.path, locator);
    if (path === openPathRef.current) return false;
    setIdState({ id, status: "ready", path });
    return true;
  }, [canResolve, id, locator]);

  let routeDocument: DocsRouteDocument;
  if (!id) {
    if (!filePath) routeDocument = { status: "home" };
    else if (!canResolve || holdPathLookup || pathOnly === filePath)
      routeDocument = { status: "ready", path: filePath };
    else routeDocument = { status: "resolving" };
  } else if (idState?.id === id) {
    routeDocument =
      idState.status === "ready"
        ? { status: "ready", path: idState.path, nodeId: id }
        : { status: "not-found", nodeId: id, offline: idState.offline };
  } else {
    const known = knownDocsPath(id);
    routeDocument = known
      ? { status: "ready", path: known, nodeId: id }
      : { status: "resolving", nodeId: id };
  }

  const openPath = routeDocument.status === "ready" ? routeDocument.path : null;
  const openNodeId = routeDocument.status === "ready" ? routeDocument.nodeId : undefined;
  useEffect(() => {
    openPathRef.current = openPath;
    openNodeIdRef.current = openNodeId ?? null;
  }, [openNodeId, openPath]);

  return { document: routeDocument, followPath, retry, relocate };
}
