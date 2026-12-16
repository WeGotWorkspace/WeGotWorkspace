import { wgwErrorMessageFromBody, wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  ProjectCollaborator,
  ProjectCollaboratorAdded,
} from "@wgw/openapi-types/projects-types";

export type { ProjectCollaborator };

const base = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/collaborators`;

/** The server's own sentence (such as "Add them to the Team instead."), for the toast. */
async function readOk(res: Response): Promise<unknown> {
  if (!res.ok) {
    throw new WgwRequestError(
      wgwErrorMessageFromBody(await res.text(), res.status, res.statusText),
      res.status,
    );
  }
  return wgwReadJson(res);
}

/** People from outside who work on the Project (#2841), for any member of its Team. */
export async function fetchProjectCollaborators(projectId: string): Promise<ProjectCollaborator[]> {
  const body = (await readOk(await wgwFetch(base(projectId)))) as { list?: ProjectCollaborator[] };
  return Array.isArray(body.list) ? body.list : [];
}

/** A team admin adds someone from outside by email: an invited guest. */
export async function addProjectCollaborator(
  projectId: string,
  email: string,
): Promise<ProjectCollaboratorAdded> {
  const res = await wgwFetch(base(projectId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  return (await readOk(res)) as ProjectCollaboratorAdded;
}

export async function removeProjectCollaborator(
  projectId: string,
  username: string,
): Promise<void> {
  await readOk(
    await wgwFetch(`${base(projectId)}/${encodeURIComponent(username)}`, { method: "DELETE" }),
  );
}
