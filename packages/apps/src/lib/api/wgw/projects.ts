import {
  wgwErrorMessageFromBody,
  wgwFetch,
  wgwProjectsRead,
  wgwReadJson,
  wgwSettingsStateRead,
} from "@/lib/api/wgw/http";
import type {
  AccountRead,
  AccountReadView,
  SharedAccountRead,
} from "@/lib/api/wgw/shared-account-read";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  Project,
  ProjectCreateRequest,
  ProjectListResponse,
  ProjectPatchRequest,
} from "@wgw/openapi-types/projects-types";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import { projectWakeTarget } from "@/lib/live/wake/wake-targets";

/** A Team the caller is in, as the Projects UI needs it: its slug, name and the caller's role. */
export type ProjectTeam = {
  slug: string;
  displayName: string;
  isTeamAdmin: boolean;
};

export type ProjectTeamsResult = { username: string; teams: ProjectTeam[] };

/**
 * Projects of the caller's Teams (#817, #819). Members read; team admins create, rename,
 * archive, restore and delete for good. Every failure is a `WgwRequestError` with the HTTP status.
 */
export type ProjectOperations = {
  /**
   * Active Projects come from one read per browser (kept until a write or a push
   * says otherwise); `state` is the `Project` push state the read answers for.
   * Archived Projects are read straight from the server.
   */
  list: (opts?: { archived?: boolean; state?: string }) => Promise<Project[]>;
  /** The caller and their Teams, with names: the Projects API only carries the Team slug. */
  listTeams: (opts?: { state?: string }) => Promise<ProjectTeamsResult>;
  create: (request: ProjectCreateRequest) => Promise<Project>;
  patch: (id: string, patch: ProjectPatchRequest) => Promise<Project>;
  archive: (id: string) => Promise<Project>;
  unarchive: (id: string) => Promise<Project>;
  /** Deletes an archived Project for good (a team admin of its Team). */
  purge: (id: string) => Promise<void>;
};

async function readOk(res: Response, label: string): Promise<unknown> {
  if (!res.ok) {
    const detail = wgwErrorMessageFromBody(await res.text(), res.status, res.statusText);
    throw new WgwRequestError(`${label} failed (${res.status}): ${detail}`, res.status);
  }
  return wgwReadJson(res);
}

function jsonInit(method: string, body?: object): RequestInit {
  return body === undefined
    ? { method }
    : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

type SettingsStateGroups = {
  user?: { username?: string };
  groups?: { id: string; displayName: string; isTeamAdmin?: boolean }[];
};

/** `principals/groups/{slug}` → `{slug}`; the Projects API names Teams by slug. */
function slugOfGroupUri(uri: string): string {
  const trimmed = uri.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** The shared answer, or the same `WgwRequestError` a direct read would throw. */
function sharedJson(result: AccountRead, label: string): unknown {
  if (!result.ok) {
    throw new WgwRequestError(`${label} failed (${result.status})`, result.status);
  }
  return result.json;
}

export function createWgwProjectOperations(
  reads: { projects: SharedAccountRead; settings: AccountReadView } = {
    projects: wgwProjectsRead,
    settings: wgwSettingsStateRead,
  },
): ProjectOperations {
  // A write changes the Team's Projects: no tab may keep the list it read before.
  const project = async (path: string, init: RequestInit, label: string) => {
    const stored = (await readOk(await wgwFetch(path, init), label)) as Project;
    reads.projects.invalidate();
    // #2983: the Project's room (collaborators) and its Team room (members).
    wakeAfterWrite([projectWakeTarget(stored.id, stored.teamSlug)]);
    return stored;
  };

  return {
    list: async (opts) => {
      if (opts?.archived) {
        const path = "/projects?archived=1";
        return ((await readOk(await wgwFetch(path), `GET ${path}`)) as ProjectListResponse).list;
      }
      const result = await (opts?.state
        ? reads.projects.readForState(opts.state)
        : reads.projects.read());
      return (sharedJson(result, "GET /projects") as ProjectListResponse).list;
    },
    // The Teams ride UserSettings (#3221): a Team join moves its state, so the kept answer is
    // current while push is healthy and a Project ring needs no settings read of its own.
    listTeams: async () => {
      const body = sharedJson(
        await reads.settings.read(),
        "UserSettings/get",
      ) as SettingsStateGroups;
      return {
        username: body.user?.username ?? "",
        teams: (body.groups ?? []).map((group) => ({
          slug: slugOfGroupUri(group.id),
          displayName: group.displayName,
          isTeamAdmin: group.isTeamAdmin === true,
        })),
      };
    },
    create: (request) => project("/projects", jsonInit("POST", request), "POST /projects"),
    patch: (id, patch) =>
      project(`/projects/${encodeURIComponent(id)}`, jsonInit("PATCH", patch), "PATCH /projects"),
    archive: (id) =>
      project(`/projects/${encodeURIComponent(id)}/archive`, jsonInit("POST"), "Archive project"),
    unarchive: (id) =>
      project(`/projects/${encodeURIComponent(id)}/unarchive`, jsonInit("POST"), "Restore project"),
    purge: async (id) => {
      const target = projectWakeTarget(id, null);
      await readOk(
        await wgwFetch(`/projects/${encodeURIComponent(id)}`, jsonInit("DELETE")),
        "Delete project",
      );
      reads.projects.invalidate();
      wakeAfterWrite([target]);
    },
  };
}
