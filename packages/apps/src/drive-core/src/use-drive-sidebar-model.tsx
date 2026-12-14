import { useCallback, useEffect, useMemo, useRef } from "react";
import { HardDrive } from "lucide-react";
import { projectsWithFolder } from "@/drive-core/src/drive-project-folder";
import { driveProjectFolderUiPath } from "@/drive-core/src/use-drive-project-scope";
import type { WorkspaceProject } from "@/lib/projects/projects-store";
import { DriveViewIcon } from "@/drive-core/src/drive-view-icons";
import { FILES_BROWSER_SIDEBAR_PRIMARY_ORDER } from "@/drive-core/src/files-browser-sidebar";
import type { ViewKey } from "@/lib/files/drive-models";
import type { DriveUILabels } from "@/drive-core/src/drive-labels";
import type { MenuItemProps } from "@/menu-item/src/menu-item";
import { ProjectMark } from "@/projects-ui/src/project-mark";
import { DriveUploadsBadge } from "@/drive-core/src/drive-uploads-badge";

type UseDriveSidebarModelArgs = {
  labels: DriveUILabels;
  view: ViewKey;
  /** Files in the upload queue, or null when this Drive has no queue. */
  uploads?: { count: number; failed: number; paused?: boolean } | null;
  /** Group drive roots with display labels (path key + SST label). */
  sidebarGroupRoots: ReadonlyArray<{ path: string; label: string }>;
  selectView: (view: ViewKey) => void;
  sidebarDropZoneProps: (
    targetKey: string,
    onDrop: (ids: string[]) => void,
  ) => Pick<
    MenuItemProps,
    "isDropTarget" | "onDragEnter" | "onDragOver" | "onDragLeave" | "onDrop"
  >;
  commitMoveToFolder: (ids: string[], destinationPath: string) => void;
  /** A Project is selected: the sidebar lists only its folder (#818). */
  hidePersonalDrive?: boolean;
  /** Someone from outside: only Shared with me, no drives or Projects (Epic #2840). */
  sharedOnly?: boolean;
  /** The suite's active Projects; those with a Drive folder get their own section. */
  projects?: readonly WorkspaceProject[];
  /** Project ids the Project/Team filter keeps; null = all. */
  selectedProjectIds?: readonly string[] | null;
};

function isMyDriveView(view: ViewKey) {
  return view.type === "folder" && (view.path === "My Drive" || view.path.startsWith("My Drive/"));
}

function isTrashView(view: ViewKey) {
  return view.type === "folder" && (view.path === "Trash" || view.path.startsWith("Trash/"));
}

function isGroupView(view: ViewKey, groupPath: string) {
  return (
    view.type === "folder" && (view.path === groupPath || view.path.startsWith(`${groupPath}/`))
  );
}

function isUnderRoot(path: string, root: string) {
  return path === root || path.startsWith(`${root}/`);
}

/**
 * Each folder row in the sidebar (Personal, Trash, Team drives, Projects)
 * remembers the last folder opened inside it. Clicking the row goes back
 * there; clicking it again while it is selected goes to its root.
 */
function useSidebarFolderMemory(
  view: ViewKey,
  roots: readonly string[],
  selectView: (view: ViewKey) => void,
) {
  const lastFolderByRoot = useRef(new Map<string, string>());
  const rootsKey = roots.join("\n");
  useEffect(() => {
    if (view.type !== "folder") return;
    // The deepest root wins: a Project folder lives inside its Team drive.
    const root = rootsKey
      .split("\n")
      .filter((candidate) => candidate && isUnderRoot(view.path, candidate))
      .sort((a, b) => b.length - a.length)[0];
    if (root) lastFolderByRoot.current.set(root, view.path);
  }, [rootsKey, view]);

  return useCallback(
    (root: string, selected: boolean) => {
      const remembered = lastFolderByRoot.current.get(root);
      const path = selected || !remembered ? root : remembered;
      lastFolderByRoot.current.set(root, path);
      selectView({ type: "folder", path });
    },
    [selectView],
  );
}

export function useDriveSidebarModel({
  labels,
  view,
  uploads = null,
  sidebarGroupRoots,
  selectView,
  sidebarDropZoneProps,
  commitMoveToFolder,
  hidePersonalDrive = false,
  sharedOnly = false,
  projects = [],
  selectedProjectIds = null,
}: UseDriveSidebarModelArgs) {
  const projectFolderPaths = useMemo(
    () =>
      projectsWithFolder(projects).flatMap((project) => {
        const path = driveProjectFolderUiPath(project);
        return path ? [path] : [];
      }),
    [projects],
  );
  const openFolderRoot = useSidebarFolderMemory(
    view,
    ["My Drive", "Trash", ...sidebarGroupRoots.map((root) => root.path), ...projectFolderPaths],
    selectView,
  );
  const primarySidebarItems = useMemo<MenuItemProps[]>(() => {
    const byId = {
      home: {
        label: labels.sidebarHome,
        selected: view.type === "all",
        onClick: () => selectView({ type: "all" }),
        icon: <DriveViewIcon view={{ type: "all" }} />,
      },
      shared: {
        label: labels.sidebarSharedWithMe,
        selected: view.type === "shared",
        onClick: () => selectView({ type: "shared" }),
        icon: <DriveViewIcon view={{ type: "shared" }} />,
      },
      recent: {
        label: labels.sidebarRecent,
        selected: view.type === "recent",
        onClick: () => selectView({ type: "recent" }),
        icon: <DriveViewIcon view={{ type: "recent" }} />,
      },
      starred: {
        label: labels.sidebarStarred,
        selected: view.type === "starred",
        onClick: () => selectView({ type: "starred" }),
        icon: <DriveViewIcon view={{ type: "starred" }} />,
      },
      // Only while the queue has files or the view is open; failed files keep it.
      uploads:
        (uploads && uploads.count > 0) || view.type === "uploads"
          ? {
              label: labels.sidebarUploads,
              selected: view.type === "uploads",
              onClick: () => selectView({ type: "uploads" }),
              icon: <DriveViewIcon view={{ type: "uploads" }} />,
              badge: uploads && uploads.count > 0 ? <DriveUploadsBadge {...uploads} /> : null,
            }
          : null,
      trash: {
        label: labels.sidebarTrash,
        selected: isTrashView(view),
        onClick: () => openFolderRoot("Trash", isTrashView(view)),
        icon: <DriveViewIcon view={{ type: "folder", path: "Trash" }} />,
        ...sidebarDropZoneProps("Trash", (ids) => commitMoveToFolder(ids, "Trash")),
      },
    } satisfies Record<(typeof FILES_BROWSER_SIDEBAR_PRIMARY_ORDER)[number], MenuItemProps | null>;

    if (sharedOnly) return [byId.shared, byId.starred];
    return FILES_BROWSER_SIDEBAR_PRIMARY_ORDER.flatMap((id) => byId[id] ?? []);
  }, [
    labels,
    commitMoveToFolder,
    openFolderRoot,
    selectView,
    sharedOnly,
    sidebarDropZoneProps,
    uploads,
    view,
  ]);

  const groupSidebarItems = useMemo<MenuItemProps[]>(() => {
    const personal: MenuItemProps = {
      label: labels.sidebarMyDrive,
      selected: isMyDriveView(view),
      onClick: () => openFolderRoot("My Drive", isMyDriveView(view)),
      icon: <HardDrive className="size-3.5" />,
      ...sidebarDropZoneProps("My Drive", (ids) => commitMoveToFolder(ids, "My Drive")),
    };
    // A folder inside a Project folder selects that Project, not also its Team drive.
    const projectPaths = projectFolderPaths;
    const inProjectFolder = projectPaths.some((path) => isGroupView(view, path));
    const groups = sidebarGroupRoots
      .filter((root) => !projectPaths.includes(root.path))
      .map((root) => {
        const selected = isGroupView(view, root.path) && !inProjectFolder;
        return {
          label: root.label,
          selected,
          onClick: () => openFolderRoot(root.path, selected),
          icon: <DriveViewIcon view={{ type: "folder", path: root.path }} />,
          ...sidebarDropZoneProps(root.path, (ids) => commitMoveToFolder(ids, root.path)),
        };
      });
    if (sharedOnly) return [];
    return hidePersonalDrive ? groups : [personal, ...groups];
  }, [
    hidePersonalDrive,
    sharedOnly,
    commitMoveToFolder,
    labels.sidebarMyDrive,
    openFolderRoot,
    projectFolderPaths,
    sidebarDropZoneProps,
    sidebarGroupRoots,
    view,
  ]);

  // The Project folders live inside the Team drives, which list only their roots: no duplicates.
  const projectSidebarItems = useMemo<MenuItemProps[]>(() => {
    const inScope = projectsWithFolder(projects).filter(
      (project) => !selectedProjectIds || selectedProjectIds.includes(project.id),
    );
    return inScope.flatMap((project) => {
      const path = driveProjectFolderUiPath(project);
      if (!path) return [];
      return {
        label: project.name,
        selected: isGroupView(view, path),
        onClick: () => openFolderRoot(path, isGroupView(view, path)),
        icon: <ProjectMark color={project.color} />,
        ...sidebarDropZoneProps(path, (ids) => commitMoveToFolder(ids, path)),
      } satisfies MenuItemProps;
    });
  }, [
    commitMoveToFolder,
    openFolderRoot,
    projects,
    selectedProjectIds,
    sidebarDropZoneProps,
    view,
  ]);

  return { primarySidebarItems, groupSidebarItems, projectSidebarItems };
}
