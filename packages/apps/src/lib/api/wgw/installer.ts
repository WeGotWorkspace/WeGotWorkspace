import { apiErrorText } from "@/lib/api/wgw/error-text";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { wgwApiBaseUrl, wgwReadJson } from "@/lib/api/wgw/http";
import type {
  WgwInstallerActionResponse,
  WgwInstallerBootstrapResponse,
  WgwInstallerDbDriver,
} from "@/lib/api/wgw/types";

type RequestOptions = { signal?: AbortSignal };

export type InstallerRequirementsPayload = {
  dbDriver: WgwInstallerDbDriver;
};

export type InstallerDatabasePayload = {
  dbDriver: WgwInstallerDbDriver;
  sqlitePath: string;
  dataDir?: string;
  mysqlHost: string;
  mysqlPort: number;
  mysqlDb: string;
  mysqlUser: string;
  mysqlPassword: string;
};

export type InstallerSitePayload = {
  baseUriOverride: string;
  timezone: string;
  enableFiles: boolean;
  enableCalendars: boolean;
  enableContacts: boolean;
  showBrowserUi: boolean;
};

export type InstallerInstallPayload = {
  username: string;
  displayName: string;
  email: string;
  password: string;
  passwordConfirm: string;
  mailEnabled: boolean;
  mailImapHost: string;
  mailImapPort: string;
  mailImapSecurity: string;
  mailSmtpHost: string;
  mailSmtpPort: string;
  mailSmtpSecurity: string;
  meetEnabled: boolean;
  rtcStunUrl: string;
  rtcTurnUrl: string;
  rtcTurnSecret: string;
  appUrl?: string;
};

function installerApiBaseUrl(): string {
  return `${wgwApiBaseUrl()}/installer`.replace(/\/+$/, "");
}

async function installerRequest(path: string, init?: RequestInit): Promise<Response> {
  const url = `${installerApiBaseUrl()}${path}`;
  return fetch(url, {
    cache: "no-store",
    ...init,
  });
}

async function readInstallerError(res: Response, fallback: string): Promise<string> {
  try {
    const detail = apiErrorText(await wgwReadJson(res));
    if (detail !== null) {
      return detail;
    }
  } catch {
    // Fall through to plain-text parsing below.
  }
  try {
    const text = await res.text();
    if (text.trim() !== "") return text.trim();
  } catch {
    // Ignore secondary parse errors.
  }
  return fallback;
}

async function requestInstallerAction(
  action:
    | "welcome_next"
    | "requirements_check"
    | "requirements_next"
    | "database_test"
    | "database_next"
    | "site_next"
    | "install",
  payload: object,
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  const res = await installerRequest("/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, payload }),
    signal: opts?.signal,
  });
  if (!res.ok) {
    throw new WgwRequestError(
      await readInstallerError(res, `POST /installer/action failed (${res.status})`),
      res.status,
    );
  }
  return (await wgwReadJson(res)) as WgwInstallerActionResponse;
}

export async function fetchInstallerBootstrap(
  opts?: RequestOptions,
): Promise<WgwInstallerBootstrapResponse> {
  const res = await installerRequest("/bootstrap", { signal: opts?.signal });
  if (!res.ok) {
    throw new WgwRequestError(
      await readInstallerError(res, `GET /installer/bootstrap failed (${res.status})`),
      res.status,
    );
  }
  return (await wgwReadJson(res)) as WgwInstallerBootstrapResponse;
}

export async function installerWelcomeNext(
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  return requestInstallerAction("welcome_next", {}, opts);
}

export async function installerRequirementsCheck(
  payload: InstallerRequirementsPayload,
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  return requestInstallerAction("requirements_check", payload, opts);
}

export async function installerRequirementsNext(
  payload: InstallerRequirementsPayload,
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  return requestInstallerAction("requirements_next", payload, opts);
}

export async function installerDatabaseTest(
  payload: InstallerDatabasePayload,
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  return requestInstallerAction("database_test", payload, opts);
}

export async function installerDatabaseNext(
  payload: InstallerDatabasePayload,
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  return requestInstallerAction("database_next", payload, opts);
}

export async function installerSiteNext(
  payload: InstallerSitePayload,
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  return requestInstallerAction("site_next", payload, opts);
}

export async function installerInstall(
  payload: InstallerInstallPayload,
  opts?: RequestOptions,
): Promise<WgwInstallerActionResponse> {
  return requestInstallerAction("install", payload, opts);
}
