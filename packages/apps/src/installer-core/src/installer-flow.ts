import type {
  InstallerDatabasePayload,
  InstallerInstallPayload,
  InstallerSitePayload,
  InstallerServerCheck,
  WgwInstallerRuntimeState,
} from "@/lib/models/installer-types";
import { toInstallerServerChecks } from "@/installer-core/src/installer-models";
import type { WgwInstallerErrorCode } from "@/lib/api/wgw";
import { DEFAULT_PUBLIC_STUN_URLS_CSV } from "@/lib/rtc/default-stun";

export type InstallerScreen = "welcome" | "database" | "account" | "ready" | "interrupt";

const DEFAULT_SQLITE_PATH = "wgw-content/db.sqlite";

export function installerHasDatabaseFromEnv(state: WgwInstallerRuntimeState | null): boolean {
  if (!state) return false;
  return Boolean(state.dbFromEnv);
}

export function installerBlockingChecks(
  state: WgwInstallerRuntimeState | null,
): InstallerServerCheck[] {
  return toInstallerServerChecks(state).filter((check) => check.status === "error");
}

export function installerScreenFromState(state: WgwInstallerRuntimeState | null): InstallerScreen {
  if (!state) return "welcome";
  if (state.alreadyInstalled || state.step === "done" || state.step === "installed") {
    return "ready";
  }
  if (state.step === "account" || state.step === "site") {
    return "account";
  }
  if (state.step === "database") {
    return installerHasDatabaseFromEnv(state) ? "account" : "database";
  }
  if (state.step === "requirements" && installerBlockingChecks(state).length > 0) {
    return "interrupt";
  }
  return "welcome";
}

export function installerDefaultEngine(state: WgwInstallerRuntimeState | null): "sqlite" | "mysql" {
  if (installerHasDatabaseFromEnv(state) && state?.dbDriver === "sqlite") {
    return "sqlite";
  }
  return "mysql";
}

/** The public address of this install: the browser origin plus the install base path. */
export function installerAppUrl(origin: string, baseUri: string | undefined): string {
  const base = (baseUri ?? "/").trim().replace(/^\/+|\/+$/g, "");
  return base === "" ? origin : `${origin}/${base}`;
}

export function buildInstallerSitePayload(
  state: WgwInstallerRuntimeState | null,
): InstallerSitePayload {
  const base = state?.baseUri ?? "/";
  return {
    baseUriOverride: base === "/" ? "" : base.replace(/^\/+|\/+$/g, ""),
    timezone: state?.timezone ?? "UTC",
    enableFiles: true,
    enableCalendars: true,
    enableContacts: true,
    showBrowserUi: false,
  };
}

export function buildInstallerInstallPayload(
  username: string,
  password: string,
  email: string,
  appUrl: string,
): InstallerInstallPayload {
  return {
    username,
    displayName: username,
    email: email.trim(),
    password,
    passwordConfirm: password,
    appUrl: appUrl.trim(),
    mailEnabled: false,
    mailImapHost: "",
    mailImapPort: "993",
    mailImapSecurity: "ssl",
    mailSmtpHost: "",
    mailSmtpPort: "587",
    mailSmtpSecurity: "starttls",
    meetEnabled: true,
    rtcStunUrl: DEFAULT_PUBLIC_STUN_URLS_CSV,
    rtcTurnUrl: "",
    rtcTurnSecret: "",
  };
}

export function buildInstallerDatabasePayload(
  engine: "sqlite" | "mysql",
  state: WgwInstallerRuntimeState | null,
  mysql?: {
    host: string;
    port: string;
    database: string;
    username: string;
    password: string;
  },
  dataDir?: string,
): InstallerDatabasePayload {
  return {
    dbDriver: engine,
    sqlitePath: state?.db.sqlitePath ?? DEFAULT_SQLITE_PATH,
    ...(dataDir !== undefined && dataDir !== "" ? { dataDir: dataDir } : {}),
    mysqlHost: mysql?.host ?? state?.db.mysqlHost ?? "127.0.0.1",
    mysqlPort: Number(mysql?.port || state?.db.mysqlPort || 3306),
    mysqlDb: mysql?.database ?? state?.db.mysqlDb ?? "wgw",
    mysqlUser: mysql?.username ?? state?.db.mysqlUser ?? "wgw",
    mysqlPassword: mysql?.password ?? "",
  };
}

export function isUsernameTakenError(message: string): boolean {
  return /username/i.test(message) && /taken|already exists/i.test(message);
}

/** A failed installer action, with the server's `errorCode` when it sent one. */
export class InstallerActionError extends Error {
  constructor(
    message: string,
    readonly code: WgwInstallerErrorCode | null = null,
  ) {
    super(message);
    this.name = "InstallerActionError";
  }
}

/** Every code is listed, so a new one has to be placed on or off the data folder field. */
const DATA_DIR_ERROR_CODES: Record<WgwInstallerErrorCode, boolean> = {
  data_dir_not_absolute: true,
  data_dir_parent_missing: true,
  data_dir_published: true,
  data_dir_not_writable: true,
  data_dir_owned: true,
};

/** The server refused the typed data folder. */
export function isInstallerDataDirError(code: WgwInstallerErrorCode | null | undefined): boolean {
  return code != null && DATA_DIR_ERROR_CODES[code] === true;
}

/** Turn a raw installer/PDO failure into a short line for the Database screen. */
export function formatInstallerDatabaseError(message: string): string {
  const text = message
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const hostPort = text.match(/Host:\s*([^,\s]+),\s*Port:\s*(\d+)/i);
  const where = hostPort ? ` at ${hostPort[1]}:${hostPort[2]}` : "";

  if (/2002|2003|connection refused|could not find driver|couldn't connect/i.test(text)) {
    return `Could not reach MySQL${where}. Check the host and port, or use SQLite.`;
  }
  if (/1045|access denied/i.test(text)) {
    return "MySQL rejected that username or password.";
  }
  if (/1049|unknown database/i.test(text)) {
    return "That database does not exist.";
  }
  if (
    /^could not reach mysql/i.test(text) ||
    /^mysql rejected/i.test(text) ||
    /^that database does not exist/i.test(text)
  ) {
    return text.endsWith(".") ? text : `${text}.`;
  }
  return "Could not connect to the database. Check your settings, or use SQLite.";
}
