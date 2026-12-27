import type {
  InstallerDatabasePayload,
  InstallerInstallPayload,
  InstallerRequirementsPayload,
  InstallerSitePayload,
  InstallerAPIOperations,
  InstallerBackendStep,
  WgwInstallerActionResponse,
  WgwInstallerRuntimeState,
} from "@/lib/models/installer-types";

function cloneState(state: WgwInstallerRuntimeState): WgwInstallerRuntimeState {
  return structuredClone(state);
}

/** Client-side installer actions for Storybook and offline demos. */
export function createMockInstallerOperations(
  seed: WgwInstallerRuntimeState,
): InstallerAPIOperations {
  let state = cloneState(seed);

  const respond = (
    patch: Partial<WgwInstallerRuntimeState> | InstallerBackendStep,
  ): WgwInstallerActionResponse => {
    if (typeof patch === "string") {
      state = { ...state, step: patch };
    } else {
      state = { ...state, ...patch };
    }
    return { ok: true, state: cloneState(state) };
  };

  return {
    welcomeNext: async () => respond("requirements"),
    requirementsCheck: async (payload: InstallerRequirementsPayload) =>
      respond({ dbDriver: payload.dbDriver }),
    requirementsNext: async (payload: InstallerRequirementsPayload) =>
      respond({ step: "database", dbDriver: payload.dbDriver }),
    databaseTest: async () => respond(state),
    databaseNext: async (payload: InstallerDatabasePayload) =>
      respond({
        step: "site",
        dbDriver: payload.dbDriver,
        db: {
          sqlitePath: payload.sqlitePath,
          mysqlHost: payload.mysqlHost,
          mysqlPort: payload.mysqlPort,
          mysqlDb: payload.mysqlDb,
          mysqlUser: payload.mysqlUser,
        },
      }),
    siteNext: async (payload: InstallerSitePayload) =>
      respond({
        step: "site",
        timezone: payload.timezone,
        enableFiles: payload.enableFiles,
        enableCalendars: payload.enableCalendars,
        enableContacts: payload.enableContacts,
        showBrowserUi: payload.showBrowserUi,
      }),
    install: async (_payload: InstallerInstallPayload) =>
      respond({ step: "done", alreadyInstalled: true }),
  };
}
