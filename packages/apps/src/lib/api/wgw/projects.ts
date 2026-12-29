import {
  wgwFetch,
  wgwProjectsRead,
  wgwReadJson,
  wgwSettingsStateRead,
  wgwSignedInUsername,
} from "@/lib/api/wgw/http";
import {
  projectsError,
  projectsJmap,
  queryAll,
  type ProjectsJmapDeps,
} from "@/lib/api/wgw/projects-jmap";
import type {
  AccountRead,
  AccountReadView,
  SharedAccountRead,
} from "@/lib/api/wgw/shared-account-read";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  Project,
  ProjectCreateRequest,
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
 * Projects of the caller's Teams (#817, #819), over JMAP (`urn:wgw:jmap:projects`, #3226).
 * Members read; team admins create, rename, archive, restore and delete for good. Every failure
 * is a `WgwRequestError` with the status the REST route had.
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

/** The signed-in account over `/jmap`. */
export const wgwProjectsJmapDeps: ProjectsJmapDeps = {
  fetch: (path, init) => wgwFetch(path, init ?? {}),
  readJson: (res) => wgwReadJson(res),
  accountId: () => wgwSignedInUsername(),
};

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
  jmap: ProjectsJmapDeps = wgwProjectsJmapDeps,
): ProjectOperations {
  /** One `Project/set`; the stored Project, or the refusal as the REST route's error. */
  const write = async (
    label: string,
    args: Record<string, unknown>,
    bucket: "created" | "updated",
    key: string,
  ) => {
    const [answer = {}] = await projectsJmap(jmap, label, [["Project/set", args, "s"]]);
    const refusals = bucket === "created" ? answer.notCreated : answer.notUpdated;
    const refused = (refusals as Record<string, object> | null)?.[key];
    if (refused) throw projectsError(label, refused);
    const stored = (answer[bucket] as Record<string, Project | null> | null)?.[key];
    if (!stored) throw new WgwRequestError(`${label} failed (502): no Project in the answer`, 502);
    // A write changes the Team's Projects: no tab may keep the list it read before.
    reads.projects.invalidate();
    // #2983: the Project's room (collaborators) and its Team room (members).
    wakeAfterWrite([projectWakeTarget(stored.id, stored.teamSlug)]);
    return stored;
  };
  const update = (label: string, id: string, patch: Record<string, unknown>) =>
    write(label, { update: { [id]: patch } }, "updated", id);

  return {
    list: async (opts) => {
      if (opts?.archived) {
        return (
          await queryAll<Project>(jmap, "Read archived projects", "Project", {
            filter: { archived: true },
          })
        ).list;
      }
      const result = await (opts?.state
        ? reads.projects.readForState(opts.state)
        : reads.projects.read());
      return (sharedJson(result, "Read projects") as { list: Project[] }).list;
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
    create: (request) => write("Create project", { create: { p: request } }, "created", "p"),
    patch: (id, patch) => update("Update project", id, patch),
    archive: (id) => update("Archive project", id, { archived: true }),
    unarchive: (id) => update("Restore project", id, { archived: false }),
    purge: async (id) => {
      const target = projectWakeTarget(id, null);
      const [answer = {}] = await projectsJmap(jmap, "Delete project", [
        ["Project/set", { destroy: [id] }, "s"],
      ]);
      const refused = (answer.notDestroyed as Record<string, object> | null)?.[id];
      if (refused) throw projectsError("Delete project", refused);
      reads.projects.invalidate();
      wakeAfterWrite([target]);
    },
  };
}
