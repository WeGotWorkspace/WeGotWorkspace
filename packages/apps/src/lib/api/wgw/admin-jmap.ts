import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { issueDriveDownloadTicket, startNativeDownload } from "@/lib/api/wgw/drive-download-ticket";
import {
  ADMIN_CAPABILITY,
  CORE_CAPABILITY,
  JmapClient,
  JmapRequestError,
  type JmapInvocation,
  type JmapMethodErrorArgs,
} from "@/lib/jmap-client";

/**
 * The admin types over JMAP (urn:wgw:jmap:admin, #3231): AdminSettings, AdminSecurityPolicy,
 * AdminStorage, AdminJob, AdminBackup and the method AdminMailDelivery/test. Only an admin's
 * Session has the capability. Failures throw {@link WgwRequestError} with the HTTP status the
 * REST route answered, so the admin page keeps classifying on `status` and `code`.
 */
const USING = [CORE_CAPABILITY, ADMIN_CAPABILITY];

/** The push types that wake the admin page. */
export const ADMIN_PUSH_TYPES = {
  settings: "AdminSettings",
  securityPolicy: "AdminSecurityPolicy",
  jobs: "AdminJob",
  backups: "AdminBackup",
} as const;

export type AdminJobId = "update" | "search_reindex";

/** `update` properties served without the environment checks (the old progress poll). */
export const ADMIN_UPDATE_PROGRESS_PROPERTIES = [
  "id",
  "inProgress",
  "phase",
  "current",
  "download",
  "phaseProgress",
  "cancelRequested",
  "cancelAllowed",
] as const;

/** One page of backups: the updater keeps a handful of files. */
const BACKUP_PAGE = 100;

/** A request header the transport turns into `noResponseTimeout` (an update runs in-request). */
const LONG_REQUEST_HEADER = "X-Wgw-Long-Request";

type AdminObject = Record<string, unknown>;
type SetError = { type?: string; description?: string; code?: string; status?: number };

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

function adminJmapClient(): JmapClient {
  cachedClient ??= new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      const long = headers.has(LONG_REQUEST_HEADER);
      headers.delete(LONG_REQUEST_HEADER);
      return wgwFetch(toApiRelativePath(input), {
        ...init,
        headers,
        ...(long ? { noResponseTimeout: true } : {}),
      });
    },
  });
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetAdminJmapClientForTests(): void {
  cachedClient = null;
}

function methodErrorStatus(type: string | undefined): number {
  if (type === "forbidden" || type === "accountNotFound") return 403;
  if (type === "rateLimit") return 429;
  if (type === "serverFail" || type === "serverUnavailable") return 500;
  return 400;
}

function setErrorStatus(error: SetError): number {
  if (typeof error.status === "number") return error.status;
  if (error.type === "notFound") return 404;
  if (error.type === "forbidden" || error.type === "singleton") return 403;
  if (error.type === "rateLimit") return 429;
  if (error.type === "serverFail") return 500;
  return 400;
}

/** A refused write as the error the REST route threw: the server's sentence, its status and code. */
function refused(error: SetError, what: string): WgwRequestError {
  const message = error.description ?? `${what} refused (${error.type ?? "unknown"})`;
  return new WgwRequestError(message, setErrorStatus(error), error.code ?? error.type, message);
}

/** One JMAP request; a method error or a failed request throws. */
async function adminRequest(
  what: string,
  calls: (accountId: string) => JmapInvocation[],
  opts?: { signal?: AbortSignal; long?: boolean },
): Promise<{ accountId: string; responses: Record<string, unknown>[] }> {
  const client = adminJmapClient();
  try {
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(ADMIN_CAPABILITY);
    const response = await client.request(calls(accountId), USING, {
      ...(opts?.signal ? { signal: opts.signal } : {}),
      ...(opts?.long ? { headers: { [LONG_REQUEST_HEADER]: "1" } } : {}),
    });
    const responses = response.methodResponses.map(([name, args]) => {
      if (name === "error") {
        const error = args as JmapMethodErrorArgs & { description?: string };
        const message = error.description ?? `${what} failed (${error.type})`;
        throw new WgwRequestError(message, methodErrorStatus(error.type), error.type, message);
      }
      return args;
    });
    return { accountId, responses };
  } catch (error) {
    if (error instanceof JmapRequestError) {
      throw new WgwRequestError(
        `${what} failed (${error.status ?? 0})`,
        error.status ?? 0,
        error.problemType,
        error.message,
      );
    }
    throw error;
  }
}

function firstOf(list: unknown): AdminObject {
  const first = Array.isArray(list) ? (list[0] as AdminObject | undefined) : undefined;
  if (!first) throw new WgwRequestError("The admin object is missing.", 404);
  return first;
}

/** `{Type}/get` of an admin singleton (AdminSettings, AdminSecurityPolicy, AdminStorage). */
export async function fetchAdminSingleton<T>(
  type: "AdminSettings" | "AdminSecurityPolicy" | "AdminStorage",
  opts?: { signal?: AbortSignal },
): Promise<T> {
  const { responses } = await adminRequest(
    `${type}/get`,
    (accountId) => [[`${type}/get`, { accountId, ids: ["singleton"] }, "g"]],
    opts,
  );
  return firstOf(responses[0]?.list) as T;
}

/** `{Type}/set` update of `singleton`, then its `/get` in the same request. */
export async function updateAdminSingleton<T>(
  type: "AdminSettings" | "AdminSecurityPolicy",
  patch: Record<string, unknown>,
  opts?: { signal?: AbortSignal },
): Promise<T> {
  const { responses } = await adminRequest(
    `${type}/set`,
    (accountId) => [
      [`${type}/set`, { accountId, update: { singleton: patch } }, "s"],
      [`${type}/get`, { accountId, ids: ["singleton"] }, "g"],
    ],
    opts,
  );
  const error = (responses[0]?.notUpdated as Record<string, SetError> | undefined)?.singleton;
  if (error) throw refused(error, `${type}/set`);
  return firstOf(responses[1]?.list) as T;
}

/** AdminSecurityPolicy/impact: who a proposed policy would affect. */
export async function fetchAdminSecurityPolicyImpact<T>(
  proposed: Record<string, string>,
  opts?: { signal?: AbortSignal },
): Promise<T> {
  const { responses } = await adminRequest(
    "AdminSecurityPolicy/impact",
    (accountId) => [["AdminSecurityPolicy/impact", { accountId, ...proposed }, "i"]],
    opts,
  );
  const { accountId: _accountId, ...impact } = responses[0] ?? {};
  return impact as T;
}

/** AdminJob/get of one job; with `properties`, only those (progress skips the full read). */
export async function fetchAdminJob(
  id: AdminJobId,
  opts?: { signal?: AbortSignal; properties?: readonly string[] },
): Promise<AdminObject> {
  const { responses } = await adminRequest(
    "AdminJob/get",
    (accountId) => [
      [
        "AdminJob/get",
        { accountId, ids: [id], ...(opts?.properties ? { properties: opts.properties } : {}) },
        "g",
      ],
    ],
    opts,
  );
  return firstOf(responses[0]?.list);
}

/** AdminJob/set: start a run (create), then read the job in the same request. */
export async function startAdminJob(
  object: { kind: AdminJobId } & Record<string, unknown>,
  opts?: { signal?: AbortSignal },
): Promise<AdminObject> {
  const { responses } = await adminRequest(
    "AdminJob/set",
    (accountId) => [
      ["AdminJob/set", { accountId, create: { job: object } }, "s"],
      ["AdminJob/get", { accountId, ids: [object.kind] }, "g"],
    ],
    { ...opts, long: true },
  );
  const error = (responses[0]?.notCreated as Record<string, SetError> | undefined)?.job;
  if (error) throw refused(error, "AdminJob/set");
  return firstOf(responses[1]?.list);
}

/** AdminJob/set update (`cancelRequested: true`, or `logLines: []` on `update`), then the job (or `properties` of it). */
export async function updateAdminJob(
  id: AdminJobId,
  patch: Record<string, unknown>,
  opts?: { signal?: AbortSignal; properties?: readonly string[] },
): Promise<AdminObject> {
  const properties = opts?.properties ? { properties: opts.properties } : {};
  const { responses } = await adminRequest(
    "AdminJob/set",
    (accountId) => [
      ["AdminJob/set", { accountId, update: { [id]: patch } }, "s"],
      ["AdminJob/get", { accountId, ids: [id], ...properties }, "g"],
    ],
    opts,
  );
  const error = (responses[0]?.notUpdated as Record<string, SetError> | undefined)?.[id];
  if (error) throw refused(error, "AdminJob/set");
  return firstOf(responses[1]?.list);
}

/** The calls that read the first page of backups with their objects. */
function backupCalls(accountId: string, tag: string): JmapInvocation[] {
  return [
    ["AdminBackup/query", { accountId, position: 0, limit: BACKUP_PAGE }, `${tag}q`],
    [
      "AdminBackup/get",
      { accountId, "#ids": { resultOf: `${tag}q`, name: "AdminBackup/query", path: "/ids" } },
      `${tag}g`,
    ],
  ];
}

function listOf(response: Record<string, unknown> | undefined): AdminObject[] {
  return (response?.list as AdminObject[] | undefined) ?? [];
}

/** What the admin page shows besides Users and Teams, in one request. */
export async function fetchAdminPage(opts?: { signal?: AbortSignal }): Promise<{
  accountId: string;
  settings: AdminObject;
  update: AdminObject;
  searchReindex: AdminObject;
  backups: AdminObject[];
}> {
  const { accountId, responses } = await adminRequest(
    "AdminSettings/get",
    (account) => [
      ["AdminSettings/get", { accountId: account, ids: ["singleton"] }, "s"],
      ["AdminJob/get", { accountId: account, ids: ["update", "search_reindex"] }, "j"],
      ...backupCalls(account, "b"),
    ],
    opts,
  );
  const jobs = listOf(responses[1]);
  const job = (id: AdminJobId) => {
    const found = jobs.find((candidate) => candidate.id === id);
    if (!found) throw new WgwRequestError("The admin job is missing.", 404);
    return found;
  };
  return {
    accountId,
    settings: firstOf(responses[0]?.list),
    update: job("update"),
    searchReindex: job("search_reindex"),
    backups: listOf(responses[3]),
  };
}

/** Update progress (without the environment checks) and the search job, in one request. */
export async function fetchAdminJobProgress(opts?: {
  signal?: AbortSignal;
}): Promise<{ update: AdminObject; searchReindex: AdminObject }> {
  const { responses } = await adminRequest(
    "AdminJob/get",
    (accountId) => [
      [
        "AdminJob/get",
        { accountId, ids: ["update"], properties: ADMIN_UPDATE_PROGRESS_PROPERTIES },
        "u",
      ],
      ["AdminJob/get", { accountId, ids: ["search_reindex"] }, "s"],
    ],
    opts,
  );
  return { update: firstOf(responses[0]?.list), searchReindex: firstOf(responses[1]?.list) };
}

/** The full `update` job and the backups, in one request (the update screen after a run). */
export async function fetchAdminUpdateWithBackups(opts?: {
  signal?: AbortSignal;
}): Promise<{ update: AdminObject; backups: AdminObject[] }> {
  const { responses } = await adminRequest(
    "AdminJob/get",
    (accountId) => [
      ["AdminJob/get", { accountId, ids: ["update"] }, "u"],
      ...backupCalls(accountId, "b"),
    ],
    opts,
  );
  return { update: firstOf(responses[0]?.list), backups: listOf(responses[2]) };
}

/** The first page of AdminBackup/query with its objects, in one request. */
export async function fetchAdminBackups(opts?: { signal?: AbortSignal }): Promise<AdminObject[]> {
  const { responses } = await adminRequest(
    "AdminBackup/query",
    (accountId) => backupCalls(accountId, ""),
    opts,
  );
  return listOf(responses[1]);
}

/** AdminBackup/set destroy. */
export async function deleteAdminBackup(
  name: string,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  const { responses } = await adminRequest(
    "AdminBackup/set",
    (accountId) => [["AdminBackup/set", { accountId, destroy: [name] }, "s"]],
    opts,
  );
  const error = (responses[0]?.notDestroyed as Record<string, SetError> | undefined)?.[name];
  if (error) throw refused(error, "AdminBackup/set");
}

/** A backup's download ticket, downloaded by the browser natively (no Blob in memory). */
export async function downloadAdminBackup(
  name: string,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  const { accountId, responses } = await adminRequest(
    "AdminBackup/get",
    (account) => [
      ["AdminBackup/get", { accountId: account, ids: [name], properties: ["blobId"] }, "g"],
    ],
    opts,
  );
  const blobId = (responses[0]?.list as { blobId?: string | null }[] | undefined)?.[0]?.blobId;
  if (!blobId) throw new WgwRequestError("This backup cannot be downloaded.", 400);
  const ticket = await issueDriveDownloadTicket(
    { accountId },
    { blobId, name, type: "application/zip" },
    opts?.signal,
  );
  startNativeDownload(ticket.url, name);
}

/** AdminMailDelivery/test: one test message, to `to` or the admin's own address. */
export async function sendAdminMailDeliveryTest(opts?: {
  to?: string;
  signal?: AbortSignal;
}): Promise<void> {
  await adminRequest(
    "AdminMailDelivery/test",
    (accountId) => [
      ["AdminMailDelivery/test", { accountId, ...(opts?.to ? { to: opts.to } : {}) }, "t"],
    ],
    { ...opts, long: true },
  );
}
