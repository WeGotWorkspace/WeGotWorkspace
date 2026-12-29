import { api } from "./live-matrix";

/**
 * Projects and their collaborators from the test, as another client: straight to
 * the JMAP API (urn:wgw:jmap:projects, #3226). Each call answers `{status, json}`
 * like `api()` did for the removed REST routes, so a refusal reads as a status
 * (404 notFound, 403 forbidden, 409 for an archived or default Project, 400 otherwise).
 */
const USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:projects"];

type Invocation = [string, Record<string, unknown>, string];
export type ProjectsReply = { status: number; json: unknown };

const STATUS: Record<string, number> = {
  notFound: 404,
  forbidden: 403,
  rateLimit: 429,
  invalidProperties: 400,
  invalidArguments: 400,
};

/** The `wgw:reason` codes the REST routes answered with 409. */
const CONFLICTS = new Set([
  "archived",
  "default_project",
  "not_archived",
  "purge_in_progress",
  "already_member",
  "already_collaborator",
  "local_user",
  "blocked",
]);

function refusal(error: Record<string, unknown>): ProjectsReply {
  const reason = typeof error["wgw:reason"] === "string" ? error["wgw:reason"] : undefined;
  const type = String(error.type ?? "serverFail");
  const status = reason && CONFLICTS.has(reason) ? 409 : (STATUS[type] ?? 500);
  return { status, json: { code: reason ?? type, error: error.description ?? type } };
}

async function call(
  user: string,
  methodCalls: Invocation[],
): Promise<Invocation[] | ProjectsReply> {
  const res = await api(user, "POST", "/jmap", { using: USING, methodCalls });
  if (res.status !== 200) return res;
  const responses = (res.json as { methodResponses: Invocation[] }).methodResponses;
  const failed = responses.find(([name]) => name === "error");
  return failed ? refusal(failed[1]) : responses;
}

function result(responses: Invocation[], callId: string): Record<string, unknown> {
  return responses.find(([, , id]) => id === callId)?.[1] ?? {};
}

async function setOne(
  user: string,
  type: "Project" | "ProjectCollaborator",
  args: Record<string, unknown>,
  pick: (set: Record<string, unknown>) => unknown,
): Promise<ProjectsReply> {
  const responses = await call(user, [[`${type}/set`, { accountId: user, ...args }, "s"]]);
  if (!Array.isArray(responses)) return responses;
  const set = result(responses, "s");
  for (const key of ["notCreated", "notUpdated", "notDestroyed"]) {
    const refused = Object.values((set[key] as Record<string, Record<string, unknown>>) ?? {});
    if (refused[0]) return refusal(refused[0]);
  }
  return { status: 200, json: pick(set) };
}

/** The Projects `user` sees (`archived` for the archived ones), up to 500. */
export async function listProjects(user: string, archived = false): Promise<ProjectsReply> {
  const responses = await call(user, [
    ["Project/query", { accountId: user, filter: { archived }, limit: 500 }, "q"],
    [
      "Project/get",
      { accountId: user, "#ids": { resultOf: "q", name: "Project/query", path: "/ids" } },
      "g",
    ],
  ]);
  if (!Array.isArray(responses)) return responses;
  return { status: 200, json: { list: result(responses, "g").list } };
}

export async function getProject(user: string, id: string): Promise<ProjectsReply> {
  const responses = await call(user, [["Project/get", { accountId: user, ids: [id] }, "g"]]);
  if (!Array.isArray(responses)) return responses;
  const found = (result(responses, "g").list as unknown[] | undefined)?.[0];
  return found ? { status: 200, json: found } : { status: 404, json: { code: "not_found" } };
}

export function createProject(
  user: string,
  body: { teamSlug: string; name: string; color?: string },
): Promise<ProjectsReply> {
  return setOne(
    user,
    "Project",
    { create: { p: body } },
    (set) => (set.created as Record<string, unknown>).p,
  );
}

export function archiveProject(user: string, id: string): Promise<ProjectsReply> {
  return setOne(
    user,
    "Project",
    { update: { [id]: { archived: true } } },
    (set) => (set.updated as Record<string, unknown>)[id],
  );
}

/** Purges an archived Project (Project/set destroy). */
export function purgeProject(user: string, id: string): Promise<ProjectsReply> {
  return setOne(user, "Project", { destroy: [id] }, () => null);
}

/** Adds a collaborator; answers `{collaborator, invitationMailed}` like the REST route did. */
export function addCollaborator(
  user: string,
  projectId: string,
  body: { email?: string; username?: string; displayName?: string },
): Promise<ProjectsReply> {
  return setOne(user, "ProjectCollaborator", { create: { c: { projectId, ...body } } }, (set) => {
    const { invitationMailed, ...collaborator } = (
      set.created as Record<string, Record<string, unknown>>
    ).c!;
    return { collaborator, invitationMailed };
  });
}

/** Removes the collaborator `username` from a Project. */
export async function removeCollaborator(
  user: string,
  projectId: string,
  username: string,
): Promise<ProjectsReply> {
  const responses = await call(user, [
    ["ProjectCollaborator/query", { accountId: user, filter: { projectId } }, "q"],
    [
      "ProjectCollaborator/get",
      {
        accountId: user,
        "#ids": { resultOf: "q", name: "ProjectCollaborator/query", path: "/ids" },
      },
      "g",
    ],
  ]);
  if (!Array.isArray(responses)) return responses;
  const rows = (result(responses, "g").list as { id: string; username: string }[]) ?? [];
  const row = rows.find((r) => r.username === username);
  if (!row) return { status: 404, json: { code: "not_found" } };
  return setOne(user, "ProjectCollaborator", { destroy: [row.id] }, () => null);
}
