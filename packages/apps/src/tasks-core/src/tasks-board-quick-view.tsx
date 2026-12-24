import type { ReactNode } from "react";
import { ArrowUpRight, MoreVertical, Trash2 } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/ui/popover";
import type { Task } from "@/lib/models/tasks-types";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import "@/tasks-core/src/tasks-board.css";

export type TasksBoardQuickViewProps = {
  task: Task | null;
  /** The card the popover hangs off. */
  anchor: HTMLElement | null;
  L: TasksUILabels;
  readOnly: boolean;
  /** Open the full task in the side panel. */
  onExpand: (taskId: string) => void;
  onDelete: (taskId: string) => void;
  onClose: () => void;
  /** The task's own `TasksDetailView`, the same one the list and side panel show; a compact skin sizes it down. */
  children: ReactNode;
};

/** The foot of the quick view's detail view: the comment count and the way to the full task. */
export function TasksBoardQuickViewFooter({
  L,
  commentCount,
  onOpen,
}: {
  L: TasksUILabels;
  /** Omitted when the count is not known; only the way to the full task shows. */
  commentCount?: number;
  onOpen: () => void;
}) {
  return (
    <div className="tasks-board-quick-view__footer">
      <span>{commentCount == null ? null : L.boardComments(commentCount)}</span>
      <Button
        variant="ghost"
        size="sm"
        label={L.boardOpenTask}
        icon={<ArrowUpRight className="size-3.5" aria-hidden />}
        onClick={onOpen}
      />
    </div>
  );
}

/**
 * A card clicked: the task's detail view in a popover by the card. It is the same view as
 * the list's and the side panel's (one form, one autosave), in the compact skin of
 * `tasks-board.css`; only the expand and delete actions are the popover's own.
 */
export function TasksBoardQuickView({
  task,
  anchor,
  L,
  readOnly,
  onExpand,
  onDelete,
  onClose,
  children,
}: TasksBoardQuickViewProps) {
  return (
    <Popover open={task != null && anchor != null} onOpenChange={(open) => !open && onClose()}>
      {/* Anchor on the card itself: the popover follows it, however the board scrolls. */}
      <PopoverAnchor virtualRef={{ current: anchor }} />
      {task ? (
        <PopoverContent
          className="tasks-board-quick-view tasks-dialog-surface"
          aria-label={task.title || L.untitledTask}
          side="right"
          align="start"
          collisionPadding={12}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <div className="tasks-board-quick-view__actions">
            <DropdownMenu
              align="end"
              contentClassName="min-w-[11rem] p-1.5"
              items={[
                {
                  id: "expand",
                  label: L.boardExpand,
                  icon: <ArrowUpRight />,
                  onClick: () => onExpand(task.id),
                },
                {
                  id: "delete",
                  label: L.delete,
                  icon: <Trash2 />,
                  severity: "danger",
                  disabled: readOnly,
                  onClick: () => onDelete(task.id),
                },
              ]}
              trigger={
                <IconButton
                  label={L.boardMoreActions}
                  icon={<MoreVertical />}
                  size="sm"
                  variant="ghost"
                />
              }
            />
          </div>
          {children}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
