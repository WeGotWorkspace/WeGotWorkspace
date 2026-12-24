import { normalizeApiVirtualPath } from "@/lib/files/api-path";
import { normalizeOfflinePath } from "@/lib/offline/core/offline-path";
import { projectsStore } from "@/lib/projects/projects-store";
import { SHARE_GROUP_PREFIX } from "@/lib/sharing/collection-share";
import type { WakeTarget } from "./wake-rooms";

/**
 * Which rooms a write wakes, from what the writer's tab knows about the written thing (#2983,
 * #2980 "How apps plug in"). Apps hand over the collection, path or channel they just wrote;
 * these helpers turn it into {@link WakeTarget}s. Nothing here reads content: the targets only
 * pick rooms, and a wake carries none of it.
 */

/** The Project fields a target needs. */
export type WakeProject = {
  id: string;
  teamSlug: string;
  resources: { driveFolderPath?: string | null };
};

/** The scope fields every Team-shareable collection carries (task list, calendar, notebook, channel). */
export type WakeCollectionScope = {
  scope?: string | null;
  groupSlug?: string | null;
  projectId?: string | null;
  shareWith?: Record<string, unknown> | null;
};

/** The Projects this tab knows (active ones: an archived Project has no room). */
export function knownWakeProjects(): readonly WakeProject[] {
  try {
    return projectsStore().getSnapshot().projects;
  } catch {
    return [];
  }
}

/**
 * A Project item: the Project room and its Team room. A collaborator's tab holds no Team room,
 * so for them only the Project room goes out (the send skips rooms the tab does not hold).
 */
export function projectWakeTarget(
  projectId: string,
  teamSlug: string | null | undefined,
  projects: readonly WakeProject[] = knownWakeProjects(),
): WakeTarget {
  const team = teamSlug || projects.find((project) => project.id === projectId)?.teamSlug || null;
  return { room: "project", projectId, teamSlug: team };
}

/**
 * A collection's rooms: a Project collection wakes the Project (and its Team), a Team collection
 * its Team, and a personal one each Team it is shared with as a group grant. Named user grants
 * keep the named wake (#1662); personal collections otherwise wake nobody (own devices: #2523
 * question 10).
 */
export function collectionWakeTargets(
  collection: WakeCollectionScope | null | undefined,
  projects: readonly WakeProject[] = knownWakeProjects(),
): WakeTarget[] {
  if (!collection) return [];
  const targets: WakeTarget[] = [];
  const groupSlug = collection.groupSlug?.trim() || null;
  if (collection.projectId) {
    targets.push(projectWakeTarget(collection.projectId, groupSlug, projects));
  } else if (collection.scope === "group" && groupSlug) {
    targets.push({ room: "team", teamSlug: groupSlug });
  }
  for (const [grantee, rights] of Object.entries(collection.shareWith ?? {})) {
    if (rights == null || !grantee.startsWith(SHARE_GROUP_PREFIX)) continue;
    const slug = grantee.slice(SHARE_GROUP_PREFIX.length).trim();
    if (slug) targets.push({ room: "team", teamSlug: slug });
  }
  return targets;
}

/** A Team address book id is `group-{slug}`; personal and inbound shares have no room. */
export function addressBookWakeTargets(addressBookId: string | null | undefined): WakeTarget[] {
  const id = addressBookId?.trim() ?? "";
  if (!id.startsWith("group-")) return [];
  const slug = id.slice("group-".length);
  return slug ? [{ room: "team", teamSlug: slug }] : [];
}

/**
 * A Drive path's rooms: inside a Project folder the Project (and its Team), inside a Team folder
 * (`/groups/{slug}/…`) the Team, a personal path none.
 */
export function drivePathWakeTargets(
  path: string | null | undefined,
  projects: readonly WakeProject[] = knownWakeProjects(),
): WakeTarget[] {
  if (!path) return [];
  const normalized = normalizeApiVirtualPath(path);
  for (const project of projects) {
    const folder = project.resources.driveFolderPath;
    if (!folder) continue;
    const root = normalizeApiVirtualPath(folder);
    if (root !== "/" && (normalized === root || normalized.startsWith(`${root}/`))) {
      return [projectWakeTarget(project.id, project.teamSlug, projects)];
    }
  }
  const team = /^\/groups\/([^/]+)/.exec(normalized)?.[1];
  return team ? [{ room: "team", teamSlug: team }] : [];
}

/**
 * A thread write in an open document or sheet (comment, reply, reaction, resolve): its collab
 * room, so everyone with it open (guests included) is woken, plus the Team or Project room of
 * its Drive folder for members without it open.
 */
export function documentWakeTargets(
  path: string | null | undefined,
  projects: readonly WakeProject[] = knownWakeProjects(),
): WakeTarget[] {
  if (!path) return [];
  return [
    // `docsCollabRoomKey(path)`, without loading the collab persistence (Yjs) into every app.
    { room: "doc", collabRoom: normalizeOfflinePath(path) },
    ...drivePathWakeTargets(path, projects),
  ];
}
