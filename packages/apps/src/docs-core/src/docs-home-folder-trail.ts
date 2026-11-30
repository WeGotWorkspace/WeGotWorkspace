import type { PathBreadcrumbItem } from "@/path-breadcrumb/src/path-breadcrumb";
import type { WorkspaceProject } from "@/lib/projects/projects-store";
import { projectsWithFolder } from "@/drive-core/src/drive-project-folder";
import { docsProjectPathPrefix } from "@/docs-core/src/use-docs-project-scope";
import type { DocsHomeView } from "@/docs-core/src/docs-home-shared";

export type DocsHomeFolderTrail = {
  /** The open folder's name. */
  title: string;
  /** The drive (or Project folder) and the folders between it and the open one. */
  crumbs: PathBreadcrumbItem[];
};

/**
 * The header of a drive view: at a drive or Project folder's top its sidebar
 * name with no trail; deeper, the open folder's name after the trail. Null
 * outside a drive. Paths are API prefixes.
 */
export function docsHomeFolderTrail(
  view: DocsHomeView,
  drives: readonly { pathPrefix: string; label: string }[],
  projects: readonly WorkspaceProject[],
): DocsHomeFolderTrail | null {
  if (view.type !== "drive") return null;
  const path = view.pathPrefix.replace(/^\/+|\/+$/g, "");
  const roots = [
    ...drives.map((drive) => ({ prefix: drive.pathPrefix, label: drive.label })),
    ...projectsWithFolder(projects).flatMap((project) => {
      const prefix = docsProjectPathPrefix(project);
      return prefix ? [{ prefix, label: project.name }] : [];
    }),
  ].filter(({ prefix }) => prefix);
  const lower = path.toLowerCase();
  const root = roots
    .filter(({ prefix }) => {
      const p = prefix.toLowerCase();
      return lower === p || lower.startsWith(`${p}/`);
    })
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  if (!root) return null;
  const segments = path
    .slice(root.prefix.length + 1)
    .split("/")
    .filter(Boolean);
  if (segments.length === 0) return { title: root.label, crumbs: [] };
  const crumbs: PathBreadcrumbItem[] = [{ label: root.label, path: root.prefix }];
  segments.slice(0, -1).forEach((segment, index) => {
    crumbs.push({
      label: segment,
      path: `${root.prefix}/${segments.slice(0, index + 1).join("/")}`,
    });
  });
  return { title: segments[segments.length - 1]!, crumbs };
}
