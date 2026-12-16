import { useEffect } from "react";
import { isExternalAccount, rememberProjectCollaborator } from "@/lib/api/wgw/external-account";
import {
  projectsStore,
  useProjects,
  type ProjectsSnapshot,
  type ProjectsStatus,
  type ProjectsStore,
} from "@/lib/projects/projects-store";

export type ProjectCollaboratorShell = {
  /** Someone from outside (`origin = guest`, Epic #2840). */
  external: boolean;
  /** Someone from outside who works on at least one Project (#2841 chunk G). */
  collaborator: boolean;
  /** The Projects are still loading: whether they collaborate is not known yet. */
  pending: boolean;
};

const SETTLED: ReadonlySet<ProjectsStatus> = new Set(["ready", "offline", "error"]);

const NO_PROJECTS: ProjectsSnapshot = { status: "idle", projects: [], teams: [], archived: [] };

/** A member never needs the answer: read nothing for them. */
const MEMBER_STORE = {
  getSnapshot: () => NO_PROJECTS,
  subscribe: () => () => undefined,
} as unknown as ProjectsStore;

/**
 * Whether this account is a Project collaborator. A guest's Projects list holds only the
 * Projects they collaborate on, so any Project at all makes them one; a guest with only file
 * shares has none and keeps the Docs, Drive and Sheets shell.
 */
export function useProjectCollaborator(): ProjectCollaboratorShell {
  const external = isExternalAccount();
  const snapshot = useProjects(external ? projectsStore() : MEMBER_STORE);
  const lostAllProjects = external && snapshot.status === "ready" && snapshot.projects.length === 0;
  useEffect(() => {
    // The server listed no Project: the grants are gone, and so is the device copy.
    if (lostAllProjects) rememberProjectCollaborator(false);
  }, [lostAllProjects]);
  if (!external) return { external, collaborator: false, pending: false };
  return {
    external,
    collaborator: snapshot.projects.length > 0,
    pending: !SETTLED.has(snapshot.status),
  };
}
