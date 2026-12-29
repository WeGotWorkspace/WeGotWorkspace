import { CORE_CAPABILITY, SETTINGS_CAPABILITY } from "@/lib/jmap-client/core/types";
import type { AccountRead } from "@/lib/api/wgw/shared-account-read";

/**
 * The caller's `UserSettings` over JMAP (urn:wgw:jmap:settings, #3221): one object with the id
 * `singleton` that replaced `GET /settings/state`, `PUT /settings/profile` and the app's use of
 * `GET /me`. The account id is the username (the JMAP Session says so), so a read needs no
 * Session request first.
 */
export const USER_SETTINGS_USING = [CORE_CAPABILITY, SETTINGS_CAPABILITY] as const;

/** The push type that wakes it. */
export const USER_SETTINGS_PUSH_TYPE = "UserSettings";

type Invocation = [string, Record<string, unknown>, string];

export type JmapPost = (body: object) => Promise<Response>;

/** One JMAP request; null when it failed before any method answered (`status` says how). */
async function call(
  post: JmapPost,
  readJson: (res: Response) => Promise<unknown>,
  methodCalls: Invocation[],
): Promise<{ status: number; responses: Invocation[] | null }> {
  const res = await post({ using: USER_SETTINGS_USING, methodCalls });
  if (!res.ok) return { status: res.status, responses: null };
  const body = (await readJson(res)) as { methodResponses?: unknown } | null;
  const responses = Array.isArray(body?.methodResponses)
    ? (body.methodResponses as Invocation[])
    : null;
  return { status: res.status, responses };
}

/** HTTP-like status for a JMAP method error, so callers keep classifying on status. */
function methodErrorStatus(type: unknown): number {
  if (type === "accountNotFound" || type === "forbidden") return 403;
  if (type === "unknownMethod" || type === "invalidArguments") return 400;
  return 500;
}

/** The `UserSettings/get` answer as the object plus its `state`, or the failure's status. */
function settingsFrom(invocation: Invocation | undefined): AccountRead {
  if (!invocation) return { ok: false, status: 500 };
  const [name, args] = invocation;
  if (name !== "UserSettings/get") return { ok: false, status: methodErrorStatus(args?.type) };
  const object = Array.isArray(args.list) ? (args.list[0] as Record<string, unknown>) : undefined;
  if (!object || typeof object !== "object") return { ok: false, status: 404 };
  return { ok: true, status: 200, json: { ...object, state: args.state } };
}

/** `UserSettings/get` of the signed-in account. */
export async function readUserSettings(
  post: JmapPost,
  readJson: (res: Response) => Promise<unknown>,
  accountId: string | null,
): Promise<AccountRead> {
  if (accountId === null) return { ok: false, status: 401 };
  const { status, responses } = await call(post, readJson, [
    ["UserSettings/get", { accountId, ids: null }, "get"],
  ]);
  if (responses === null) return { ok: false, status: status === 200 ? 500 : status };
  return settingsFrom(responses[0]);
}

/** A refused `UserSettings/set` update, as the status and code the REST call used to answer. */
export type UserSettingsSetFailure = {
  status: number;
  message: string;
  code?: string;
  properties?: string[];
};

export type UserSettingsSetResult =
  { ok: true; settings: Record<string, unknown> } | { ok: false; failure: UserSettingsSetFailure };

function setErrorStatus(type: unknown): number {
  if (type === "forbidden") return 403;
  if (type === "rateLimit") return 429;
  if (type === "notFound") return 404;
  if (type === "invalidProperties" || type === "invalidPatch") return 400;
  return 500;
}

/** `UserSettings/set` of `singleton`, then `UserSettings/get` in the same request. */
export async function updateUserSettings(
  post: JmapPost,
  readJson: (res: Response) => Promise<unknown>,
  accountId: string,
  patch: Record<string, unknown>,
): Promise<UserSettingsSetResult> {
  const { status, responses } = await call(post, readJson, [
    ["UserSettings/set", { accountId, update: { singleton: patch } }, "set"],
    ["UserSettings/get", { accountId, ids: null }, "get"],
  ]);
  if (responses === null) {
    return { ok: false, failure: { status, message: `UserSettings/set failed (${status})` } };
  }
  const [name, args] = responses[0] ?? [];
  if (name !== "UserSettings/set") {
    return {
      ok: false,
      failure: {
        status: methodErrorStatus(args?.type),
        message: String(args?.description ?? `UserSettings/set failed (${String(args?.type)})`),
        code: typeof args?.type === "string" ? args.type : undefined,
      },
    };
  }
  const refused = (args.notUpdated as Record<string, Record<string, unknown>> | undefined)
    ?.singleton;
  if (refused) {
    return {
      ok: false,
      failure: {
        status: setErrorStatus(refused.type),
        message: String(
          refused.description ?? `UserSettings/set refused (${String(refused.type)})`,
        ),
        code: typeof refused.code === "string" ? refused.code : undefined,
        properties: Array.isArray(refused.properties)
          ? (refused.properties as string[])
          : undefined,
      },
    };
  }
  const read = settingsFrom(responses[1]);
  if (!read.ok) {
    return {
      ok: false,
      failure: { status: read.status, message: `UserSettings/get failed (${read.status})` },
    };
  }
  return { ok: true, settings: read.json };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The former `GET /settings/state` shape, which the apps read. */
export function settingsStateFromUserSettings(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  return {
    user: {
      username: text(settings.username),
      displayName: text(settings.displayName),
      email: text(settings.email),
    },
    groups: Array.isArray(settings.groups) ? settings.groups : [],
    isAdmin: settings.isAdmin === true,
    logoutUrl: text(settings.logoutUrl),
    mcpEnabled: settings.mcpEnabled === true,
    mfa: settings.mfa,
  };
}

/**
 * The parts of the former `GET /me` shape that the session and the device-copy rules read. No
 * `role`: nothing in the app reads it (admin rights come from `isAdmin`).
 */
export function meFromUserSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return {
    username: text(settings.username),
    origin: settings.origin,
    projectCollaborator: settings.projectCollaborator === true,
    mfa: settings.mfa,
  };
}
