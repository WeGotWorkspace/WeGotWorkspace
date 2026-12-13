import { useCallback, useEffect, useMemo, useRef } from "react";
import { Files, HardDrive } from "lucide-react";
import { DriveViewIcon } from "@/drive-core/src/drive-view-icons";
import { FILES_BROWSER_SIDEBAR_PRIMARY_ORDER } from "@/drive-core/src/files-browser-sidebar";
import type { MenuItemProps } from "@/menu-item/src/menu-item";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import type { DocsHomeDrive } from "@/docs-core/src/docs-home-drives";
import type { DocsHomeView } from "@/docs-core/src/docs-home-shared";
import { docsProjectPathPrefix } from "@/docs-core/src/use-docs-project-scope";
import { projectsWithFolder } from "@/drive-core/src/drive-project-folder";
import { ProjectMark } from "@/projects-ui/src/project-mark";
import type { WorkspaceProject } from "@/lib/projects/projects-store";

type UseDocsHomeSidebarModelArgs = {
  labels: DocsUILabels;
  drives: DocsHomeDrive[];
  view: DocsHomeView;
  selectView: (view: DocsHomeView) => void;
  /** The suite's Projects; those with a Drive folder get their own section. */
  projects?: readonly WorkspaceProject[];
  /** The Project ids the filter keeps; null for "All Teams". */
  selectedProjectIds?: readonly string[] | null;
  /** Someone from outside: only Shared with me, no drives or Projects (Epic #2840). */
  sharedOnly?: boolean;
};

function samePath(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

function isUnderPrefix(path: string, prefix: string) {
  const p = path.toLowerCase();
  const root = prefix.toLowerCase();
  return p === root || p.startsWith(`${root}/`);
}

/** The deepest sidebar root (drive or Project folder) the open folder lies in. */
export function docsHomeSidebarRoot(view: DocsHomeView, roots: readonly string[]): string | null {
  if (view.type !== "drive") return null;
  return (
    roots
      .filter((root) => root && isUnderPrefix(view.pathPrefix, root))
      .sort((a, b) => b.length - a.length)[0] ?? null
  );
}

export function useDocsHomeSidebarModel({
  labels,
  drives,
  view,
  selectView,
  projects = [],
  selectedProjectIds = null,
  sharedOnly = false,
}: UseDocsHomeSidebarModelArgs) {
  const primaryItems = useMemo<MenuItemProps[]>(() => {
    const byId = {
      home: {
        label: labels.homeAllDocs,
        icon: <Files className="size-3.5" />,
        selected: view.type === "all",
        onClick: () => selectView({ type: "all" }),
      },
      shared: {
        label: labels.homeSharedWithMe,
        icon: <DriveViewIcon view={{ type: "shared" }} />,
        selected: view.type === "shared",
        onClick: () => selectView({ type: "shared" }),
      },
      recent: {
        label: labels.homeRecent,
        icon: <DriveViewIcon view={{ type: "recent" }} />,
        selected: view.type === "recent",
        onClick: () => selectView({ type: "recent" }),
      },
      starred: {
        label: labels.homeStarred,
        icon: <DriveViewIcon view={{ type: "starred" }} />,
        selected: view.type === "starred",
        onClick: () => selectView({ type: "starred" }),
      },
      // Docs has no upload queue: files reach Drive's Uploads view, not Docs home.
      uploads: null,
      trash: {
        label: labels.homeTrash,
        icon: <DriveViewIcon view={{ type: "folder", path: "Trash" }} />,
        selected: view.type === "trash",
        onClick: () => selectView({ type: "trash" }),
      },
    } satisfies Record<(typeof FILES_BROWSER_SIDEBAR_PRIMARY_ORDER)[number], MenuItemProps | null>;

    if (sharedOnly) return [byId.shared, byId.starred];
    return FILES_BROWSER_SIDEBAR_PRIMARY_ORDER.flatMap((id) => byId[id] ?? []);
  }, [
    sharedOnly,
    labels.homeAllDocs,
    labels.homeRecent,
    labels.homeSharedWithMe,
    labels.homeStarred,
    labels.homeTrash,
    selectView,
    view.type,
  ]);

  const lastFolderByRoot = useRef(new Map<string, string>());
  const openRoot = useCallback(
    (root: string, selected: boolean) => {
      // Back to the folder last open in this drive; a click on the open drive goes to its top.
      const remembered = lastFolderByRoot.current.get(root.toLowerCase());
      const pathPrefix = selected || !remembered ? root : remembered;
      lastFolderByRoot.current.set(root.toLowerCase(), pathPrefix);
      selectView({ type: "drive", pathPrefix });
    },
    [selectView],
  );

  const projectEntries = useMemo(
    () =>
      projectsWithFolder(projects)
        .filter((project) => !selectedProjectIds || selectedProjectIds.includes(project.id))
        .flatMap((project) => {
          const prefix = docsProjectPathPrefix(project);
          return prefix ? [{ project, prefix }] : [];
        }),
    [projects, selectedProjectIds],
  );

  const rootsKey = [
    ...drives.map((drive) => drive.pathPrefix ?? ""),
    ...projectEntries.map(({ prefix }) => prefix),
  ].join("\n");
  const selectedRoot = useMemo(
    () => docsHomeSidebarRoot(view, rootsKey.split("\n")),
    [rootsKey, view],
  );
  useEffect(() => {
    if (view.type === "drive" && selectedRoot) {
      lastFolderByRoot.current.set(selectedRoot.toLowerCase(), view.pathPrefix);
    }
  }, [selectedRoot, view]);

  // A Project folder lives inside its Team drive, which lists only its root: no duplicates.
  const driveItems = useMemo<MenuItemProps[]>(
    () =>
      (sharedOnly ? [] : drives)
        .filter(
          (drive) =>
            !projectEntries.some(
              ({ prefix }) => drive.pathPrefix?.toLowerCase() === prefix.toLowerCase(),
            ),
        )
        .map((drive) => {
          const selected = Boolean(
            selectedRoot && drive.pathPrefix && samePath(selectedRoot, drive.pathPrefix),
          );
          return {
            label: drive.label,
            icon: <HardDrive className="size-3.5" />,
            selected,
            onClick: () => openRoot(drive.pathPrefix, selected),
          };
        }),
    [drives, openRoot, projectEntries, selectedRoot, sharedOnly],
  );

  const projectItems = useMemo<MenuItemProps[]>(
    () =>
      projectEntries.map(({ project, prefix }) => {
        const selected = Boolean(selectedRoot && samePath(selectedRoot, prefix));
        return {
          label: project.name,
          icon: <ProjectMark color={project.color} />,
          selected,
          onClick: () => openRoot(prefix, selected),
        };
      }),
    [openRoot, projectEntries, selectedRoot],
  );

  return { primaryItems, driveItems, projectItems };
}
