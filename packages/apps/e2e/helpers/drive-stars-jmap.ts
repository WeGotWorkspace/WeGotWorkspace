/**
 * Stars straight over JMAP, as a second device would set or read them: the FileNode
 * `isStarred` extension (#3222), which replaced `GET /files/starred` and
 * `POST/DELETE /files/star`. A star is per person.
 */

const USING = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:filenode",
  // FileNode/get returns `path` only with the tree extension.
  "https://wegotworkspace.org/jmap/filenode-tree",
  "https://wegotworkspace.org/jmap/filenode-stars",
];

type Invocation = [string, Record<string, unknown>, string];

/** Posts one JMAP request body to `/api/v1/jmap` as some user; answers status and JSON. */
export type JmapSend = (body: unknown) => Promise<{ status: number; json: unknown }>;

/** Who the calls run as: the transport and the JMAP account id (the username). */
export type JmapCaller = { send: JmapSend; accountId: string };

async function call({ send }: JmapCaller, methodCalls: Invocation[]): Promise<Invocation[]> {
  const res = await send({ using: USING, methodCalls });
  if (res.status !== 200) throw new Error(`JMAP stars: ${res.status} ${JSON.stringify(res.json)}`);
  const responses = (res.json as { methodResponses: Invocation[] }).methodResponses;
  const failed = responses.find(([name]) => name === "error");
  if (failed) throw new Error(`JMAP stars: ${JSON.stringify(failed[1])}`);
  return responses;
}

function listOf(responses: Invocation[], callId: string): Array<Record<string, unknown>> {
  const hit = responses.find(([, , id]) => id === callId);
  return ((hit?.[1].list as Array<Record<string, unknown>> | undefined) ?? []).filter(Boolean);
}

/** `/users/alice/a.md` for `users/alice/a.md/`: the form FileNode `path` has. */
export function virtualPath(apiPath: string): string {
  return `/${apiPath.replace(/^\/+/, "").replace(/\/+$/, "")}`;
}

/** The paths the caller has starred: `FileNode/query { isStarred: true }` and the nodes. */
export async function starredPathsOverJmap(caller: JmapCaller): Promise<string[]> {
  const { accountId } = caller;
  const responses = await call(caller, [
    ["FileNode/query", { accountId, filter: { isStarred: true } }, "q"],
    [
      "FileNode/get",
      {
        accountId,
        "#ids": { resultOf: "q", name: "FileNode/query", path: "/ids" },
        properties: ["path"],
      },
      "g",
    ],
  ]);
  return listOf(responses, "g").map((node) => String(node.path));
}

/** Stars or unstars the node at `apiPath`, found by its name and then its exact path. */
export async function setStarOverJmap(
  caller: JmapCaller,
  apiPath: string,
  starred: boolean,
): Promise<void> {
  const target = virtualPath(apiPath);
  const name = target.split("/").pop() ?? "";
  const { accountId } = caller;
  const found = await call(caller, [
    [
      "FileNode/query",
      { accountId, filter: { nameMatch: name.replace(/[\\*?[\]]/g, "\\$&") } },
      "q",
    ],
    [
      "FileNode/get",
      {
        accountId,
        "#ids": { resultOf: "q", name: "FileNode/query", path: "/ids" },
        properties: ["path"],
      },
      "g",
    ],
  ]);
  const node = listOf(found, "g").find((candidate) => candidate.path === target);
  if (!node) throw new Error(`JMAP stars: no node at ${target}`);
  const id = String(node.id);
  const set = await call(caller, [
    ["FileNode/set", { accountId, update: { [id]: { isStarred: starred } } }, "s"],
  ]);
  const refused = (set[0][1].notUpdated as Record<string, unknown> | null | undefined)?.[id];
  if (refused) throw new Error(`JMAP stars: ${target} refused: ${JSON.stringify(refused)}`);
}
