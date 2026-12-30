import { slugify } from "../../client/ids.mjs";
import { USING, jmap1, setOk } from "../../client/jmap.mjs";
import { davUrl, projectFolder } from "./paths.mjs";

/**
 * Creates one piece of standing structure as its owner (the project's PM),
 * who is made team admin of the Team it belongs to.
 * Team channels already exist: creating a Team provisions its default
 * channel, so the reconciler only looks it up.
 */
export function createInfra({ world, client, origin, admin }) {
  // Adding a channel or a task list to a Team is for its team admins, so the
  // organization admin appoints the owner first (Team/set, #3227). Appointing twice is a no-op.
  const appointOwner = async (item) =>
    setOk(
      await jmap1(admin, USING.teams, "Team/set", { accountId: admin.username, update: { [item.scope]: { [`members/${item.owner}/isTeamAdmin`]: true } } }),
      `appoint ${item.owner} in Team ${item.scope}`,
    );
  return async function infraCreate(item) {
    const owner = client(item.owner);
    if (item.type === "channel" && item.key.startsWith("channel:team:")) {
      const { list } = await owner.get("/api/v1/chat/channels");
      const ch = list.find((c) => c.groupSlug === item.scope && c.isDefault) ?? list.find((c) => c.groupSlug === item.scope);
      if (!ch) throw new Error(`no default channel for Team ${item.scope} visible to ${item.owner}`);
      return { channelId: ch.id };
    }
    if (item.type === "channel") {
      await appointOwner(item);
      const res = await owner.request("POST", "/api/v1/chat/channels", { json: { name: slugify(item.name), kind: "channel", groupSlug: item.scope } });
      if (res.ok) return { channelId: res.json.id };
      const { list } = await owner.get("/api/v1/chat/channels");
      const ch = list.find((c) => c.name === slugify(item.name) && c.groupSlug === item.scope);
      if (!ch) throw new Error(`create channel ${item.name}: HTTP ${res.status} ${res.text.slice(0, 200)}`);
      return { channelId: ch.id };
    }
    if (item.type === "tasklist") {
      const { list } = await jmap1(owner, USING.tasks, "TaskList/get", { accountId: item.owner, ids: null, properties: ["id", "name"] });
      const found = list.find((l) => l.name === item.name);
      if (found) return { listId: found.id };
      await appointOwner(item);
      const set = setOk(
        await jmap1(owner, USING.tasks, "TaskList/set", { accountId: item.owner, create: { l: { name: item.name, "wgw:groupSlug": item.scope } } }),
        `create task list ${item.name}`,
      );
      return { listId: set.created.l.id };
    }
    if (item.type === "folder" && item.key.startsWith("folder:team:")) return { path: `/groups/${item.scope}` };
    if (item.type === "folder") {
      const path = projectFolder(world, item.project);
      const res = await owner.raw("MKCOL", davUrl(origin, path) + "/", { auth: "basic" });
      if (![201, 405].includes(res.status)) throw new Error(`MKCOL ${path}: HTTP ${res.status} ${res.text.slice(0, 200)}`);
      return { path };
    }
    throw new Error(`unknown infra type ${item.type}`);
  };
}
