import { useMemo, useState, type ReactElement } from "react";
import type { ListDropZoneProps } from "@/hooks/use-sidebar-list-drag";
import { normalizeTag } from "@/lib/tags/tag-rules";
import { TagRenameDialog } from "@/tag/src/tag-rename-dialog";
import type { TagSidebarEntry } from "@/tag/src/tag-sidebar-section";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import { nextTasksTagView, tagOfView, tagView } from "@/tasks-core/src/tasks-tags";
import type { TasksTagsState } from "@/tasks-core/src/use-tasks-tags";

type SidebarDropZoneProps = (target: string, onDrop: (ids: string[]) => void) => object;

/** The tag in use that a `tag:` view shows, in its own spelling, or null. */
export function tagInUseOfView(view: string, tagsInUse: readonly string[]): string | null {
  const tagged = tagOfView(view);
  if (tagged === null) return null;
  return tagsInUse.find((tag) => normalizeTag(tag) === normalizeTag(tagged)) ?? null;
}

/**
 * The sidebar's Tags chips (#2935), as in Notes: a pick filters every list on the tag, a
 * second pick goes back to All, and tasks dropped on a chip get the tag.
 */
export function useTasksTagSidebar({
  tags,
  view,
  selectView,
  sidebarDropZoneProps,
}: {
  tags: TasksTagsState;
  view: string;
  selectView: (view: string) => void;
  sidebarDropZoneProps: SidebarDropZoneProps;
}): TagSidebarEntry[] {
  const { tagsInUse, tagTasks } = tags;
  const selected = tagInUseOfView(view, tagsInUse);
  return useMemo(
    () =>
      tagsInUse.map((tag) => ({
        tag,
        selected: tag === selected,
        onSelect: () => selectView(nextTasksTagView(view, tag)),
        ...(sidebarDropZoneProps(tagView(tag), (ids) =>
          tagTasks(ids, tag),
        ) as Partial<ListDropZoneProps>),
      })),
    [selectView, selected, sidebarDropZoneProps, tagTasks, tagsInUse, view],
  );
}

/**
 * "Edit tag" on a tag view: `onEditTag` for the pane header (only while the view's tag is
 * in use) and the rename dialog, on the Tasks dialog surface.
 */
export function useTasksTagRename({
  L,
  tags,
  view,
}: {
  L: TasksUILabels;
  tags: TasksTagsState;
  view: string;
}): { onEditTag: (() => void) | undefined; dialog: ReactElement } {
  const [renaming, setRenaming] = useState<string | null>(null);
  const current = tagInUseOfView(view, tags.tagsInUse);
  const dialog = (
    <TagRenameDialog
      open={renaming !== null}
      tag={renaming ?? ""}
      existingTags={tags.tagsInUse}
      labels={{ ...L, dialogCancel: L.cancel }}
      surfaceClassName="tasks-dialog-surface"
      onClose={() => setRenaming(null)}
      onRename={(next) => {
        if (renaming !== null) tags.renameTag(renaming, next);
      }}
    />
  );
  return { onEditTag: current ? () => setRenaming(current) : undefined, dialog };
}
