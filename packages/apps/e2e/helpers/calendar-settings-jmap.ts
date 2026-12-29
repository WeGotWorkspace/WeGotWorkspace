import { api, OWNER } from "./live-matrix";

/**
 * Calendar settings straight over JMAP (#3228), for a test that sets a user up
 * or reads what the app saved: the singletons `WorkingHours`,
 * `AvailabilitySettings` and `CalendarReplyMailbox` of `urn:wgw:jmap:calendar-settings`.
 */
const SETTINGS = "urn:wgw:jmap:calendar-settings";
const USING = ["urn:ietf:params:jmap:core", SETTINGS];

export type CalendarSettingType = "WorkingHours" | "AvailabilitySettings" | "CalendarReplyMailbox";

async function accountId(user: string): Promise<string> {
  const session = await api(user, "GET", "/jmap/session");
  const id = (session.json as { primaryAccounts?: Record<string, string> }).primaryAccounts?.[
    SETTINGS
  ];
  if (!id) throw new Error(`${user} has no ${SETTINGS} account (${session.status})`);
  return id;
}

async function call(user: string, name: string, args: Record<string, unknown>) {
  const res = await api(user, "POST", "/jmap", {
    using: USING,
    methodCalls: [[name, { accountId: await accountId(user), ...args }, "c0"]],
  });
  if (res.status !== 200) throw new Error(`${name} as ${user} failed: ${res.status}`);
  const [[kind, result]] = (res.json as { methodResponses: [string, Record<string, unknown>][] })
    .methodResponses;
  if (kind === "error") throw new Error(`${name} as ${user}: ${JSON.stringify(result)}`);
  return result;
}

/** The setting as the server holds it, without its `id`. */
export async function readCalendarSetting(
  type: CalendarSettingType,
  user = OWNER,
): Promise<Record<string, unknown>> {
  const result = await call(user, `${type}/get`, { ids: ["singleton"] });
  const [{ id: _id, ...setting }] = result.list as Record<string, unknown>[];
  return setting;
}

/** Saves `patch` on the setting; returns it as saved, or throws with the refusal. */
export async function saveCalendarSetting(
  type: CalendarSettingType,
  patch: unknown,
  user = OWNER,
): Promise<Record<string, unknown>> {
  const result = await call(user, `${type}/set`, { update: { singleton: patch } });
  const refused = (result.notUpdated as Record<string, unknown> | null)?.singleton;
  if (refused) throw new Error(`${type}/set as ${user}: ${JSON.stringify(refused)}`);
  const { id: _id, ...saved } = (result.updated as Record<string, Record<string, unknown>>)
    .singleton;
  return saved;
}
