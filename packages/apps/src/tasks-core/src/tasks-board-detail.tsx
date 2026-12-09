import type { ReactNode } from "react";
import { MoreVertical, Trash2 } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { useIsMobile } from "@/hooks/use-mobile";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { DialogDangerButton } from "@/ui/dialog-danger-button";
import { SidebarPanel } from "@/sidebar-panel/src/sidebar-panel";
import { WorkspacePanelScrim } from "@/workspace-shell/src/workspace-app-layout";
import type { Task } from "@/lib/models/tasks-types";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import "@/workspace-shell/src/workspace-app-layout.css";
import "@/tasks-core/src/tasks-board.css";

export type TasksBoardDetailProps = {
  task: Task | null;
  L: TasksUILabels;
  readOnly: boolean;
  onDelete: (taskId: string) => void;
  onClose: () => void;
  /** The task's own detail view (and its comments): the same one the list opens. */
  children: ReactNode;
};

/**
 * The full task next to the board: the suite's right-hand workspace panel on wide screens, a dialog on phones.
 */
export function TasksBoardDetail({
  task,
  L,
  readOnly,
  onDelete,
  onClose,
  children,
}: TasksBoardDetailProps) {
  const isMobile = useIsMobile();
  const title = task?.title || L.untitledTask;
  if (isMobile) {
    return (
      <Dialog open={task != null} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="tasks-dialog-surface tasks-board-detail-dialog">
          <DialogHeader>
            <DialogTitle className="sr-only">{title}</DialogTitle>
          </DialogHeader>
          <div className="tasks-board-drawer__scroll">{children}</div>
          <DialogFooter
            start={
              <DialogDangerButton
                label={L.delete}
                disabled={readOnly}
                onClick={() => task && onDelete(task.id)}
              />
            }
          >
            <Button label={L.boardDone} onClick={onClose} />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  // The right-hand workspace panel (Docs review, Sheets settings, Meet rail): docked beside
  // the board on wide layouts, over it with a scrim on narrow ones.
  return (
    <>
      <WorkspacePanelScrim open={task != null} onClick={onClose} />
      <div
        className="workspace-app-layout__panel tasks-board__panel"
        data-open={task != null ? "true" : "false"}
        aria-hidden={task == null}
        inert={task == null || undefined}
      >
        <SidebarPanel
          className="tasks-board__panel-content"
          ariaLabel={title}
          title={title}
          closeLabel={L.boardCloseTask}
          onClose={onClose}
          listClassName="tasks-board__panel-list"
          headerActions={
            <DropdownMenu
              align="end"
              contentClassName="min-w-[11rem] p-1.5"
              items={[
                {
                  id: "delete",
                  label: L.delete,
                  icon: <Trash2 />,
                  severity: "danger",
                  disabled: readOnly,
                  onClick: () => task && onDelete(task.id),
                },
              ]}
              trigger={
                <IconButton
                  label={L.boardMoreActions}
                  icon={<MoreVertical />}
                  size="md"
                  variant="outline"
                />
              }
            />
          }
        >
          {task ? children : null}
        </SidebarPanel>
      </div>
    </>
  );
}
