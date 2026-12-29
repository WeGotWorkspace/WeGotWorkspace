import { wgwProjectsJmapDeps } from "@/lib/api/wgw/projects";
import { projectsError, projectsJmap, queryAll } from "@/lib/api/wgw/projects-jmap";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { ProjectCollaborator } from "@wgw/openapi-types/projects-types";

export type { ProjectCollaborator };

/** What adding someone answers: the collaborator, and whether a sign-in link was mailed. */
export type ProjectCollaboratorAdded = {
  collaborator: ProjectCollaborator;
  invitationMailed: boolean;
};

/**
 * People from outside who work on the Project (#2841), for any member of its Team, over JMAP
 * (`ProjectCollaborator/query` and `/get`, #3226). A failure carries the server's sentence (such
 * as "Add them to the Team instead.") for the toast.
 */
export async function fetchProjectCollaborators(projectId: string): Promise<ProjectCollaborator[]> {
  const { list } = await queryAll<ProjectCollaborator>(
    wgwProjectsJmapDeps,
    "Read collaborators",
    "ProjectCollaborator",
    { filter: { projectId } },
  );
  return list;
}

/** A team admin adds someone from outside by email: an invited guest. */
export async function addProjectCollaborator(
  projectId: string,
  email: string,
): Promise<ProjectCollaboratorAdded> {
  const [answer = {}] = await projectsJmap(wgwProjectsJmapDeps, "Add collaborator", [
    ["ProjectCollaborator/set", { create: { c: { projectId, email } } }, "s"],
  ]);
  const refused = (answer.notCreated as Record<string, object> | null)?.c;
  if (refused) throw projectsError("Add collaborator", refused);
  const created = (
    answer.created as Record<string, ProjectCollaborator & { invitationMailed?: boolean }> | null
  )?.c;
  if (!created) throw new WgwRequestError("Add collaborator failed (502): no answer", 502);
  const { invitationMailed, ...collaborator } = created;
  return { collaborator, invitationMailed: invitationMailed === true };
}

/** A team admin removes a collaborator (its `id` from the list); their access ends at once. */
export async function removeProjectCollaborator(collaboratorId: string): Promise<void> {
  const [answer = {}] = await projectsJmap(wgwProjectsJmapDeps, "Remove collaborator", [
    ["ProjectCollaborator/set", { destroy: [collaboratorId] }, "s"],
  ]);
  const refused = (answer.notDestroyed as Record<string, object> | null)?.[collaboratorId];
  if (refused) throw projectsError("Remove collaborator", refused);
}
