import { useCallback, useMemo } from "react";
import { useWorkspaceApi } from "@/hooks/use-workspace-api";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import {
  createDefaultAdminApiSource,
  type AdminApiSource,
} from "@/admin-core/src/admin-api-source";
import {
  MEET_MAX_PEERS_WITH_RELAY_TREE,
  MEET_MAX_PEERS_WITHOUT_RELAY_TREE,
} from "@/admin-core/src/admin-settings-form-utils";
import { defaultMailDeliveryState } from "@/lib/models/admin-mail-delivery";
import type { AdminUIData } from "@/lib/models/admin-types";

export function useAdminAPI(source?: AdminApiSource) {
  const resolvedSource = useMemo(() => source ?? createDefaultAdminApiSource(), [source]);
  const placeholderData = useMemo<AdminUIData>(
    () => ({
      users: [],
      groups: [],
      mail: {
        smtpHost: "",
        smtpPort: 0,
        smtpSecurity: "",
      },
      mailDelivery: defaultMailDeliveryState(),
      rtc: {
        stunUrls: "",
        turnUrls: "",
        turnSecretSet: false,
        turnStaticCredentialsPresent: false,
        maxPeers: null,
        maxPeersWithoutRelayTree: MEET_MAX_PEERS_WITHOUT_RELAY_TREE,
        maxPeersWithRelayTree: MEET_MAX_PEERS_WITH_RELAY_TREE,
        maxVideoProfile: "p720",
        maxVideoProfileRelay: "p360",
        relayTree: false,
        debugLogging: false,
        forceRelay: false,
      },
      apps: {
        calendars: true,
        contacts: true,
        imipExternalEnabled: true,
        imipHourlyLimit: 100,
        imipDailyLimit: 300,
      },
      webdav: {
        sabreUi: true,
        timezone: "UTC",
        baseUri: "/",
        authRealm: "SabreDAV",
      },
      mcp: {
        enabled: false,
        endpointUrl: null,
      },
      updates: {
        installChannel: null,
        updateChannel: "stable",
        installedVersion: "",
        schemaVersion: 0,
        latest: null,
        updateAvailable: false,
        compatible: true,
        backups: [],
        checks: [],
        inProgress: false,
        phase: null,
        current: null,
        download: null,
        phaseProgress: null,
        cancelRequested: false,
        cancelAllowed: false,
        lastCheckedAt: null,
        lastCheckError: null,
        lastResult: null,
      },
      searchReindex: {
        inProgress: false,
        phase: null,
        phaseProgress: null,
        cancelRequested: false,
        lastResult: null,
        logLines: [],
      },
      currentUser: "",
      logoutUrl: "/logout",
      securityWarnings: [],
      updateLogLines: [],
    }),
    [],
  );
  const loadBootstrapFromSource = useCallback(
    (apiSource: AdminApiSource) => apiSource.loadBootstrap(),
    [],
  );
  const createOperationsFromSource = useCallback(
    (apiSource: AdminApiSource, bootstrap: Parameters<AdminApiSource["createOperations"]>[1]) =>
      apiSource.createOperations(apiSource, bootstrap),
    [],
  );

  const { phase, error, retry, successVersion, listLoading, session, data, operations } =
    useWorkspaceApi({
      source: resolvedSource,
      createDefaultSource: createDefaultAdminApiSource,
      placeholderData,
      loadBootstrap: loadBootstrapFromSource,
      createOperations: createOperationsFromSource,
      fallbackSession: mockWorkspaceSession,
    });

  return { phase, error, retry, successVersion, listLoading, session, data, operations };
}
