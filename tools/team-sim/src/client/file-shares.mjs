/**
 * Drive shares over JMAP (#3223): `FileShare`, `FileSharePath` and friends under
 * `urn:wgw:jmap:fileshare`. `accountId` is always the persona whose client sends the call.
 */
import { jmap, jmap1, setOk, USING } from "./jmap.mjs";

/** Makes a share; answers `{ share }`, or `{ error }` with the SetError when the server refused it. */
export async function tryCreateShare(client, accountId, share) {
  const result = await jmap1(client, USING.fileshare, "FileShare/set", { accountId, create: { s: share } });
  const created = result.created?.s;
  if (created) return { share: created };
  return { error: result.notCreated?.s ?? { type: "serverFail", description: "no share and no SetError" } };
}

/** Makes a share; throws with the SetError when the server refused it. */
export async function createShare(client, accountId, share) {
  const result = setOk(await jmap1(client, USING.fileshare, "FileShare/set", { accountId, create: { s: share } }), "create share");
  return result.created.s;
}

/** Everything shared with `accountId` (the "Shared with me" view); each share carries `path` and `entry`. */
export async function sharedWithMe(client, accountId) {
  const shares = new Map();
  for (let position = 0; ; ) {
    const responses = await jmap(client, USING.fileshare, [
      ["FileShare/query", { accountId, filter: { isOwner: false }, position, limit: SHARES_PAGE_SIZE }, "q"],
      ["FileShare/get", { accountId, "#ids": { resultOf: "q", name: "FileShare/query", path: "/ids" } }, "g"],
    ]);
    const query = responses.find(([, , id]) => id === "q")?.[1] ?? {};
    for (const share of responses.find(([, , id]) => id === "g")?.[1]?.list ?? []) shares.set(share.id, share);
    const ids = query.ids ?? [];
    position += ids.length;
    if (ids.length < SHARES_PAGE_SIZE || position >= (query.total ?? 0)) return [...shares.values()];
  }
}

/** Shares read per `FileShare/query` page, as the web app does. */
const SHARES_PAGE_SIZE = 200;

/** The share dialog's view of a path, or null when the persona may not see it. */
export async function sharePath(client, accountId, path) {
  const got = await jmap1(client, USING.fileshare, "FileSharePath/get", { accountId, ids: [path] });
  return (got.list ?? [])[0] ?? null;
}

/** Who the persona can share with, as the share dialog's search lists them. */
export async function searchPrincipals(client, accountId, query = "") {
  const got = await jmap1(client, USING.fileshare, "FileShare/searchPrincipals", { accountId, query });
  return got.list ?? [];
}
