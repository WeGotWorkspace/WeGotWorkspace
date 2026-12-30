import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { AccountRead } from "@/lib/api/wgw/shared-account-read";
import type { Project } from "@wgw/openapi-types/projects-types";

/** Vendor capability of Projects, their collaborators and people (#3226). */
export const PROJECTS_CAPABILITY = "urn:wgw:jmap:projects";

const USING = ["urn:ietf:params:jmap:core", PROJECTS_CAPABILITY];

/** One page of a `/query` (#3134): the app asks for a page at a time. */
export const PROJECTS_PAGE_SIZE = 100;

/** The most ids one `/get` accepts (`MAX_OBJECTS_IN_GET` on the server). */
const MAX_OBJECTS_IN_GET = 500;

/** REST reasons the server keeps in `wgw:reason` for a write refused because of the object's state. */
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

export type ProjectsJmapDeps = {
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  readJson: (res: Response) => Promise<unknown>;
  /** The JMAP account: the signed-in username. */
  accountId: () => string | null;
};

type Invocation = [string, Record<string, unknown>, string];

type SetError = { type?: string; description?: string; "wgw:reason"?: string };

/**
 * A refused call as the `WgwRequestError` the REST route threw, so callers keep classifying on
 * `status`: 404 unknown, 403 not allowed, 409 the object's state refuses it, 400 bad input,
 * 429 rate limited. The message carries the server's sentence for the toast.
 */
export function projectsError(
  label: string,
  error: SetError,
  fallbackStatus = 500,
): WgwRequestError {
  const reason = error["wgw:reason"];
  const status =
    error.type === "notFound"
      ? 404
      : error.type === "forbidden"
        ? reason && CONFLICTS.has(reason)
          ? 409
          : 403
        : error.type === "invalidProperties" || error.type === "invalidArguments"
          ? 400
          : error.type === "rateLimit"
            ? 429
            : fallbackStatus;
  const detail = error.description || error.type || "failed";
  return new WgwRequestError(`${label} failed (${status}): ${detail}`, status);
}

/**
 * One `POST /jmap` with these calls; the answers in call order. A failed request or a method
 * error throws a `WgwRequestError`.
 */
export async function projectsJmap(
  deps: ProjectsJmapDeps,
  label: string,
  calls: Invocation[],
): Promise<Record<string, unknown>[]> {
  const accountId = deps.accountId();
  if (!accountId) throw new WgwRequestError(`${label} failed (401): signed out`, 401);
  const res = await deps.fetch("/jmap", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      using: USING,
      methodCalls: calls.map(([name, args, id]) => [name, { accountId, ...args }, id]),
    }),
  });
  if (!res.ok) throw new WgwRequestError(`${label} failed (${res.status})`, res.status);
  const body = (await deps.readJson(res)) as { methodResponses?: unknown } | null;
  const responses = Array.isArray(body?.methodResponses)
    ? (body.methodResponses as Invocation[])
    : [];
  return calls.map(([, , id]) => {
    const found = responses.find((response) => response[2] === id);
    if (!found) throw new WgwRequestError(`${label} failed (502): no answer`, 502);
    if (found[0] === "error") throw projectsError(label, found[1] as SetError, 400);
    return found[1];
  });
}

/**
 * Every id a `/query` matches with its records, one page per request (#3134): a `/query` and a
 * `/get` of the page's ids by back-reference.
 */
export async function queryAll<T>(
  deps: ProjectsJmapDeps,
  label: string,
  type: string,
  args: Record<string, unknown>,
): Promise<{ list: T[]; state: string | null }> {
  const list: T[] = [];
  let state: string | null = null;
  for (let position = 0; ; position += PROJECTS_PAGE_SIZE) {
    const [query, get] = await projectsJmap(deps, label, [
      [`${type}/query`, { ...args, position, limit: PROJECTS_PAGE_SIZE }, "q"],
      [`${type}/get`, { "#ids": { resultOf: "q", name: `${type}/query`, path: "/ids" } }, "g"],
    ]);
    list.push(...((get?.list as T[] | undefined) ?? []));
    state ??= typeof get?.state === "string" ? get.state : null;
    const total = typeof query?.total === "number" ? query.total : 0;
    if (position + PROJECTS_PAGE_SIZE >= total) return { list, state };
  }
}

type Stored = { state?: unknown; list?: unknown };

/**
 * The active Projects for the shared read (`{ state, list }`). With an earlier answer it asks
 * only what changed since its state (`Project/changes`, then `Project/get` of those ids), so a
 * start or a push with nothing new costs one small request. Without one, or when the server
 * cannot tell the changes, it reads the list.
 */
export async function loadProjectsAccountRead(
  deps: ProjectsJmapDeps,
  previous: Record<string, unknown> | null,
): Promise<AccountRead> {
  try {
    const delta = previous ? await changedSince(deps, previous as Stored) : null;
    const json = delta ?? (await readActive(deps));
    return { ok: true, status: 200, json };
  } catch (error) {
    if (error instanceof WgwRequestError) return { ok: false, status: error.status ?? 500 };
    throw error;
  }
}

async function readActive(deps: ProjectsJmapDeps): Promise<Record<string, unknown>> {
  const { list, state } = await queryAll<Project>(deps, "Read projects", "Project", {
    filter: { archived: false },
  });
  return { state, list };
}

/** The earlier list brought up to date, or null when it cannot be (no state, state expired). */
async function changedSince(
  deps: ProjectsJmapDeps,
  previous: Stored,
): Promise<Record<string, unknown> | null> {
  if (typeof previous.state !== "string" || !Array.isArray(previous.list)) return null;
  let changes: Record<string, unknown>;
  try {
    [changes = {}] = await projectsJmap(deps, "Project changes", [
      ["Project/changes", { sinceState: previous.state }, "c"],
    ]);
  } catch (error) {
    // `cannotCalculateChanges` (a 400 here): read the whole list instead.
    if (error instanceof WgwRequestError && error.status === 400) return null;
    throw error;
  }
  const ids = (key: string) => (Array.isArray(changes[key]) ? (changes[key] as string[]) : []);
  const changed = [...ids("created"), ...ids("updated")];
  const gone = new Set([...ids("destroyed"), ...changed]);
  const kept = (previous.list as Project[]).filter((project) => !gone.has(project.id));
  if (changed.length === 0) {
    return { state: changes.newState, list: kept };
  }
  // `Project/get` refuses more ids than the server's bound: read the whole list instead.
  if (changed.length > MAX_OBJECTS_IN_GET) return null;
  const [got] = await projectsJmap(deps, "Read projects", [["Project/get", { ids: changed }, "g"]]);
  const fresh = ((got?.list as Project[] | undefined) ?? []).filter((project) => !project.archived);
  return { state: changes.newState, list: [...kept, ...fresh] };
}
