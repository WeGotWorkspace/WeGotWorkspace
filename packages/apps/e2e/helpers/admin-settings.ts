// Admin settings over JMAP (#3231): `AdminSettings/set` replaced `PUT /admin/settings`.
import { api, OWNER } from "./live-matrix";

export const ADMIN_USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:admin"];

/**
 * Save admin settings as `user` (an admin; the account id is the username). `patch` is the
 * `singleton` patch: `values` (setting key to value), `clearTurnSecret`, `clearSmtpPassword`,
 * `appUrl` or `updateChannel`. Throws on an HTTP error, a method error or a refusal.
 */
export async function saveAdminSettings(
  patch: Record<string, unknown>,
  user: string = OWNER,
): Promise<void> {
  const res = await api(user, "POST", "/jmap", {
    using: ADMIN_USING,
    methodCalls: [["AdminSettings/set", { accountId: user, update: { singleton: patch } }, "0"]],
  });
  const [name, args] =
    (res.json as { methodResponses?: [string, Record<string, unknown>, string][] } | null)
      ?.methodResponses?.[0] ?? [];
  const refused = (args?.notUpdated as Record<string, unknown> | undefined)?.singleton;
  if (res.status !== 200 || name !== "AdminSettings/set" || refused) {
    throw new Error(`AdminSettings/set: ${res.status} ${JSON.stringify(res.json)}`);
  }
}
