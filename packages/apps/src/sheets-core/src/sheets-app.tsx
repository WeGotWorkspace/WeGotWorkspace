import { docsHomeReturnSearch, useDocsHomeRouteView } from "@/docs-core/src/docs-home-route";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAppToast } from "@/hooks/use-app-toast";
import { WorkspaceLiveAppShell } from "@/lib/live/workspace-live-app-shell";
import { createWgwDriveOperations } from "@/lib/api/wgw/drive";
import { createWgwDriveShareOperations } from "@/lib/api/wgw/drive-shares";
import { createMockDriveShareOperations } from "@/lib/api/mock/drive-share-mock";
import { mocksInBuild } from "@/lib/api/create-workspace-source";
import { useDriveShareDialog } from "@/drive-core/src/use-drive-share-dialog";
import { ownHomeRights, useDriveShareMyRights } from "@/drive-core/src/use-drive-share-my-rights";
import { ShareDialog } from "@/share-ui/share-dialog";
import {
  isAccessTokenExpired,
  wgwCompleteLogoutNavigation,
  wgwCurrentAccessToken,
  wgwEnsureFreshAccessToken,
  wgwIsGuestSession,
  wgwLiveApiEnabled,
} from "@/lib/api/wgw/http";
import { fileNameToBrowserTitle, useDocumentTitle } from "@/lib/document-title";
import { docsSearchFromApiPath, parseDocsRouteSearch } from "@/lib/files/docs-route-search";
import { SHEETS_HOME_KIND } from "@/lib/files/file-home-kind";
import { resolveDocsOfflineUsername } from "@/lib/offline/core/offline-session";
import { buildDocsEditorUrls } from "@/docs-core/src/docs-collab-urls";
import { createWgwDocsCollabWire } from "@/docs-core/src/docs-collab-wgw-wire";
import { resolveNewDocumentName } from "@/docs-core/src/docs-home-drives";
import { DocsHomeWorkspace } from "@/docs-core/src/docs-home-workspace";
import { DocsRouteStatus } from "@/docs-core/src/docs-route-status";
import { docsSessionKnown } from "@/docs-core/src/docs-session-known";
import { useDocsAPI } from "@/docs-core/src/use-docs-api";
import { useDocsFileRename } from "@/docs-core/src/use-docs-file-rename";
import { useDocsRouteDocument } from "@/docs-core/src/use-docs-route-document";
import { useOpenDocsFile } from "@/docs-core/src/use-open-docs-file";
import type { DocsAppProps } from "@/docs-core/src/docs-app-props";
import { mergeDocsLabels } from "@/docs-core/src/docs-labels";
import { isSheetsFilePath, NEW_SPREADSHEET_TEXT } from "@/sheets-core/src/sheets-files";
import { sheetsHomeLabels } from "@/sheets-core/src/sheets-home-labels";
import { sheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsCollabWorkspace } from "@/sheets-core/src/sheets-collab-workspace";
import type { EngineMode } from "@/sheets-core/src/engine/host";
import { useSheetsImport } from "@/sheets-core/src/interop/use-sheets-import";
import { useSheetsAccessEnded } from "@/sheets-core/src/use-sheets-access-ended";
import "@/sheets-core/src/sheets-workspace.css";

const ROUTE = "/sheets" as const;
const routeLabels = mergeDocsLabels(sheetsHomeLabels);

function fileNameOf(apiPath: string): string {
  const trimmed = apiPath.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** `?engine=main` keeps formulas on the main thread (measurements); the worker is the default. */
function engineFromLocation(): EngineMode {
  if (typeof window === "undefined") return "worker";
  return new URLSearchParams(window.location.search).get("engine") === "main" ? "main" : "worker";
}

/**
 * The Sheets app: Sheets home (the Docs home with the spreadsheet file kind) at `/sheets`,
 * a spreadsheet at `/sheets?id=…` / `?file=…`, edited live on the shared collab session.
 */
export function SheetsApp({ apiSource }: DocsAppProps = {}) {
  const navigate = useNavigate();
  const { showError } = useAppToast();
  const search = useSearch({ strict: false });
  const homeRoute = useDocsHomeRouteView(ROUTE);
  const { phase, error, retry, successVersion, session, networkOperations } = useDocsAPI(apiSource);
  const routeSearch = useMemo(
    () => parseDocsRouteSearch(search as Record<string, unknown>),
    [search],
  );
  const isGuestSession = wgwIsGuestSession();
  const offlineUsername = resolveDocsOfflineUsername(session.user.username);
  const {
    document: routeDocument,
    followPath,
    retry: retryRouteDocument,
    relocate: relocateRouteDocument,
  } = useDocsRouteDocument({
    search: routeSearch,
    canResolve: wgwLiveApiEnabled() && !isGuestSession,
    username: offlineUsername,
    refreshKey: 0,
    route: ROUTE,
  });
  const filePath = routeDocument.status === "ready" ? routeDocument.path : null;
  const fileNodeId = routeDocument.status === "ready" ? routeDocument.nodeId : undefined;
  const fileName = filePath ? fileNameOf(filePath) : "";
  useDocumentTitle(fileName ? fileNameToBrowserTitle(fileName) : sheetsLabels.appName);

  const handleLogout = useCallback(() => {
    if (wgwIsGuestSession()) {
      void wgwCompleteLogoutNavigation();
      return;
    }
    window.location.assign("/logout");
  }, []);

  const openFile = useOpenDocsFile({
    canOpenById: wgwLiveApiEnabled() && !isGuestSession,
    username: offlineUsername,
    route: ROUTE,
  });
  const driveOperations = useMemo(() => createWgwDriveOperations("/"), []);
  const rename = useDocsFileRename({
    apiPath: filePath,
    operations: driveOperations,
    onRenamed: (apiPath: string) => void followPath(apiPath),
  });

  // Share, as Docs: the Drive share dialog, shown to whoever may share this file.
  const shareOperations = useMemo(
    () =>
      mocksInBuild && !wgwLiveApiEnabled()
        ? createMockDriveShareOperations()
        : createWgwDriveShareOperations(),
    [],
  );
  const shareDialog = useDriveShareDialog({
    shareOperations,
    username: session.user.username ?? "",
  });
  const rights = useDriveShareMyRights({
    path: filePath ?? "",
    operations: shareOperations,
    enabled: Boolean(filePath?.trim() && !isGuestSession),
    username: session.user.username,
  });
  const { mayShare, myRights, loading: rightsLoading, refetch: refetchRights } = rights;
  const access = useSheetsAccessEnded({
    filePath,
    rights,
    refetchRights,
    relocate: relocateRouteDocument,
    noRightsRead:
      isGuestSession || Boolean(filePath && ownHomeRights(filePath, session.user.username)),
  });
  const { collabTrouble } = access;
  const retryAfterAccessEnded = useCallback(() => {
    void refetchRights();
    retryRouteDocument();
  }, [refetchRights, retryRouteDocument]);
  // The closed state says what Docs says: access is gone, this device's copy is kept.
  const accessEndedLabels = useMemo(
    () => ({
      ...routeLabels,
      documentNotFoundTitle: routeLabels.accessLostTitle,
      documentNotFoundDescription: routeLabels.accessLostMessage,
    }),
    [],
  );

  const createSpreadsheet = useCallback(
    (apiPath: string, text: string = NEW_SPREADSHEET_TEXT) => {
      void (async () => {
        try {
          await networkOperations.saveFile(apiPath, text);
        } catch {
          showError(routeLabels.homeCreateError);
          return;
        }
        void navigate({ to: ROUTE, search: docsSearchFromApiPath(apiPath) });
      })();
    },
    [navigate, networkOperations, showError],
  );

  const fileImport = useSheetsImport({ enabled: !isGuestSession, create: createSpreadsheet });

  // Spec §2.4 "save as .ycsv": a new file next to the CSV, named after it.
  const saveAsYcsv = useCallback(
    (ycsvText: string) => {
      if (!filePath) return;
      const dir = filePath.slice(0, filePath.lastIndexOf("/")) || "/";
      const base = fileName.replace(/\.[^.]+$/, "");
      void resolveNewDocumentName(driveOperations, dir, [], base, "ycsv").then((name) =>
        createSpreadsheet(`${dir.replace(/\/$/, "")}/${name}`, ycsvText),
      );
    },
    [createSpreadsheet, driveOperations, fileName, filePath],
  );

  const [authToken, setAuthToken] = useState<string | undefined>(() => {
    const cached = wgwCurrentAccessToken();
    return cached && !isAccessTokenExpired() ? cached : undefined;
  });
  useEffect(() => {
    if (!filePath) return undefined;
    let cancelled = false;
    void wgwEnsureFreshAccessToken()
      .then((token) => !cancelled && setAuthToken(token ?? undefined))
      .catch(() => !cancelled && setAuthToken(undefined));
    return () => {
      cancelled = true;
    };
  }, [filePath, phase]);

  const collabUrls = useMemo(
    () =>
      filePath && isSheetsFilePath(filePath)
        ? {
            ...buildDocsEditorUrls(filePath, fileNodeId),
            authToken,
            onPersistForbidden: () => {
              showError(routeLabels.accessLostTitle, {
                description: routeLabels.accessLostMessage,
              });
              collabTrouble(filePath);
            },
            // A 404 on load or save, or a refused room poll: follow a move, else re-check.
            onDocumentGone: () => collabTrouble(filePath),
          }
        : undefined,
    [authToken, collabTrouble, fileNodeId, filePath, showError],
  );
  const wire = useMemo(() => createWgwDocsCollabWire(), []);
  const engine = useMemo(engineFromLocation, []);
  const userName = session.user.displayName || session.user.username || "User";

  return (
    <WorkspaceLiveAppShell
      phase={phase}
      error={error}
      retry={retry}
      errorTitle="Could not load Sheets"
      successVersion={successVersion}
      render={() =>
        routeDocument.status === "resolving" || routeDocument.status === "not-found" ? (
          <DocsRouteStatus
            document={routeDocument}
            onRetry={retryRouteDocument}
            route={ROUTE}
            labels={routeLabels}
          />
        ) : access.ended ? (
          // The server refused the rights: in place of the grid, the access-lost words.
          <DocsRouteStatus
            document={{ status: "not-found", nodeId: fileNodeId ?? "", offline: false }}
            onRetry={retryAfterAccessEnded}
            route={ROUTE}
            labels={accessEndedLabels}
          />
        ) : filePath === null ? (
          <DocsHomeWorkspace
            view={homeRoute.view}
            onViewChange={homeRoute.onViewChange}
            className="sheets-home-workspace"
            kind={SHEETS_HOME_KIND}
            labels={sheetsHomeLabels}
            session={session}
            offlineUsername={offlineUsername}
            operations={driveOperations}
            onOpenFile={openFile}
            shareOperations={shareOperations}
            onCreateDocument={isGuestSession ? undefined : (apiPath) => createSpreadsheet(apiPath)}
            fileImport={fileImport}
            onLogout={handleLogout}
          />
        ) : !collabUrls || !docsSessionKnown(phase, session.user.username) ? (
          <DocsRouteStatus
            document={{ status: "resolving" }}
            onRetry={retryRouteDocument}
            route={ROUTE}
            labels={routeLabels}
          />
        ) : (
          <>
            <SheetsCollabWorkspace
              key={`${collabUrls.room}#${access.collabEpoch}`}
              session={session}
              userName={userName}
              title={fileName}
              urls={collabUrls}
              wire={wire}
              engine={engine}
              onRename={rename.open}
              onLogout={handleLogout}
              onSaveAsYcsv={fileName.toLowerCase().endsWith(".csv") ? saveAsYcsv : undefined}
              onBackToHome={
                isGuestSession
                  ? undefined
                  : () => void navigate({ to: ROUTE, search: docsHomeReturnSearch(ROUTE) })
              }
              importReportPath={filePath}
              comments={!isGuestSession}
              // Until the rights are in, as Docs: a view-only share must not get a composer.
              canComment={myRights?.mayComment === true}
              // As Docs: locked while the rights load, so a view share never flashes editable.
              readOnly={
                isGuestSession ||
                (myRights ? myRights.mayEditContent !== true : Boolean(filePath && rightsLoading))
              }
              onShare={
                mayShare === true
                  ? () => shareDialog.openShareDialog(filePath, fileName)
                  : undefined
              }
            />
            {rename.dialog}
            <ShareDialog
              path={shareDialog.shareDialog.path}
              title={shareDialog.shareDialog.title}
              open={shareDialog.shareDialog.open}
              onOpenChange={shareDialog.handleShareDialogOpenChange}
              shareOperations={shareOperations}
              dialogSurfaceClassName="docs-dialog-surface"
            />
          </>
        )
      }
    />
  );
}
