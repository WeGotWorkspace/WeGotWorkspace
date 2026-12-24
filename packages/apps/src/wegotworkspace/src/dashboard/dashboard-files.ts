import type { WorkspaceProject as Project } from "@/lib/projects/projects-store";
import type { DashboardSource } from "@/wegotworkspace/src/dashboard/dashboard-model";
import { TEAM_SCOPE_PREFIX } from "@/lib/projects/project-match";
import { PERSONAL_PROJECT_ID } from "@/lib/projects/project-filter";
import { docsProjectPathPrefix } from "@/docs-core/src/use-docs-project-scope";

const trimPath = (path: string) => path.replace(/^\/+/, "");

function inProjectFolder(project: Project, clean: string): boolean {
  const prefix = docsProjectPathPrefix(project);
  return Boolean(prefix) && (clean === prefix || clean.startsWith(`${prefix}/`));
}

/**
 * Files in the selected scope: a Project's folder belongs to that Project, anything else under a
 * Team's folder to the Team; a file of one's own is personal.
 */
export function filesInScope<T extends { path: string }>(
  files: readonly T[],
  projectIds: string[] | null,
  projects: readonly Project[],
): T[] {
  if (projectIds === null) return [...files];
  return files.filter((entry) => {
    const clean = trimPath(entry.path);
    const parts = clean.split("/");
    if (parts[0] === "users") return projectIds.includes(PERSONAL_PROJECT_ID);
    if (projects.some((p) => projectIds.includes(p.id) && inProjectFolder(p, clean))) return true;
    const team = parts[0] === "groups" ? parts[1] : parts[0];
    return team ? projectIds.includes(`${TEAM_SCOPE_PREFIX}${team}`) : false;
  });
}

/**
 * Where a file lives: its Project (name, colour) or else its Team (name). Personal things and
 * anything unnamed show nothing.
 */
export function fileSourceOf(
  path: string,
  projects: readonly Project[],
  teams: readonly { slug: string; displayName: string }[],
): DashboardSource | undefined {
  const clean = trimPath(path);
  // The deepest Project folder wins: the longest matching prefix, not the longest name.
  const project = projects
    .filter((p) => inProjectFolder(p, clean))
    .sort(
      (a, b) => (docsProjectPathPrefix(b)?.length ?? 0) - (docsProjectPathPrefix(a)?.length ?? 0),
    )[0];
  if (project) return { label: project.name, color: project.color ?? null };
  const parts = clean.split("/");
  const slug = parts[0] === "groups" ? parts[1] : parts[0] === "users" ? undefined : parts[0];
  const label = slug ? (teams.find((t) => t.slug === slug)?.displayName ?? slug) : undefined;
  return label ? { label } : undefined;
}
