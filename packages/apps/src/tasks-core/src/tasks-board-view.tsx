import { useCallback, useMemo, useState, type ReactNode } from "react";
import { CollectionHeader } from "@/collection-layout/src/collection-layout";
import { useIsMobile } from "@/hooks/use-mobile";
import type { Task, TaskList } from "@/lib/models/tasks-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import type { SubtaskProgress } from "@/lib/models/task-subtasks";
import type { TaskSubtasksUiFor } from "@/tasks-core/src/use-task-subtasks-ui";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";
import type { TasksTaskFormValue } from "@/tasks-core/src/tasks-task-form";
import { TasksBoard } from "@/tasks-core/src/tasks-board";
import { TasksBoardDetail } from "@/tasks-core/src/tasks-board-detail";
import { sortColumnTasks } from "@/tasks-core/src/tasks-board-order";
import { type TasksBoardPlacement } from "@/tasks-core/src/tasks-board-model";
import {
  TasksBoardQuickView,
  TasksBoardQuickViewFooter,
} from "@/tasks-core/src/tasks-board-quick-view";
import type { TasksBoardQuickAdd } from "@/tasks-core/src/tasks-board-column";
import { TasksDetailView } from "@/tasks-core/src/tasks-detail-view";
import { TasksThreadSection } from "@/tasks-core/src/tasks-thread-section";
import type { TasksDetailViewProps } from "@/tasks-core/src/tasks-detail-view";

export type TasksBoardViewProps = {
  L: TasksUILabels;
  session: WorkspaceSession;
  /** The pane header (title, view switch, filters), shared with the list. */
  header: ReactNode;
  notice?: ReactNode;
  tasks: Task[];
  /** Every loaded task: an open subtask is found here when a filter hides its card. */
  allTasks?: readonly Task[];
  /** Done / total subtasks per parent task id (#1415), shown on the cards. */
  subtaskProgress?: ReadonlyMap<string, SubtaskProgress>;
  /** The "Subtask of" field and Subtasks section of an open task (#1415), as in the list's detail. */
  subtasksUiFor?: TaskSubtasksUiFor;
  /** The statuses that get a column; null for all four. */
  statuses: ReadonlySet<TaskWorkflowStatus> | null;
  taskLists: TaskList[];
  writableTaskLists: TaskList[];
  isTouch: boolean;
  quickAdd: TasksBoardQuickAdd;
  /** Placement undefined: the board is not sortable, only the status changes. */
  onMoveTask: (
    taskId: string,
    status: TaskWorkflowStatus,
    placement: TasksBoardPlacement | undefined,
  ) => void;
  /**
   * Whether cards can be put in an order. Only in one list: the place is stored on the
   * task, so in a mix of lists (All Tasks, Today, a colleague's) it would reorder other
   * people's tasks for them. A shared list is ordered for everyone.
   */
  sortable: boolean;
  onSave: (taskId: string, value: TasksTaskFormValue, opts?: { skipText?: boolean }) => void;
  onToggleComplete: (taskId: string) => void;
  onDelete: (taskId: string) => void;
  detailProps: Pick<
    TasksDetailViewProps,
    "onCreateList" | "onConfirmMove" | "loadListMembers" | "viewerUsername" | "tagEditor"
  >;
};

/**
 * Tasks as a board: the same pane header as the list, a column per status, and the task
 * open as a quick view (popover) or the full task in the side panel (a dialog on phones).
 * The detail view inside both is the one the list shows.
 */
export function TasksBoardView({
  L,
  session,
  header,
  notice,
  tasks: unordered,
  allTasks,
  subtaskProgress,
  subtasksUiFor,
  statuses,
  taskLists,
  writableTaskLists,
  isTouch,
  quickAdd,
  onMoveTask: moveTask,
  sortable,
  onSave,
  onToggleComplete,
  onDelete,
  detailProps,
}: TasksBoardViewProps) {
  // The stored place of each card, so a column reads in the order it was dragged to.
  const tasks = useMemo(
    () => (sortable ? sortColumnTasks(unordered) : unordered),
    [sortable, unordered],
  );
  const onMoveTask = useCallback(
    (taskId: string, status: TaskWorkflowStatus, placement: TasksBoardPlacement) =>
      moveTask(taskId, status, sortable ? placement : undefined),
    [moveTask, sortable],
  );
  const isMobile = useIsMobile();
  const [openId, setOpenId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const writableListIds = useMemo(
    () => new Set(writableTaskLists.map((list) => list.id)),
    [writableTaskLists],
  );
  const onOpenTask = useCallback(
    (taskId: string, element: HTMLElement) => {
      // With the side panel open a click swaps the task in it; no popover on top.
      if (isMobile || detailId != null) setDetailId(taskId);
      else {
        setOpenId(taskId);
        setAnchor(element);
      }
    },
    [isMobile, detailId],
  );

  const findOpen = (id: string | null) =>
    id == null ? null : ((allTasks ?? tasks).find((task) => task.id === id) ?? null);
  const quickTask = findOpen(openId);
  const detailTask = findOpen(detailId);
  const writable = (task: Task | null) => task != null && writableListIds.has(task.taskListId);

  // A subtask opens where its parent is shown: in the popover, or in the side panel.
  const openSubtask = (taskId: string) => {
    if (detailId != null) setDetailId(taskId);
    else setOpenId(taskId);
  };
  const renderDetail = (task: Task, footer: ReactNode) => {
    const subtasks = subtasksUiFor?.(task, openSubtask);
    return (
      <TasksDetailView
        key={task.id}
        task={task}
        L={L}
        taskLists={writable(task) ? writableTaskLists : taskLists}
        allTaskLists={taskLists}
        readOnly={!writable(task)}
        onSave={(taskId, value, opts) => onSave(taskId, value, opts)}
        onToggleComplete={onToggleComplete}
        parentField={subtasks?.parentField}
        footer={
          <>
            {subtasks?.section}
            {footer}
          </>
        }
        {...detailProps}
      />
    );
  };

  return (
    <div className="tasks-board-pane relative flex min-h-0 min-w-0 flex-1">
      <section className="workspace-app-layout__main flex min-w-0 flex-1 flex-col">
        <CollectionHeader>{header}</CollectionHeader>
        {notice}
        <TasksBoard
          tasks={tasks}
          subtaskProgress={subtaskProgress}
          statuses={statuses}
          taskLists={taskLists}
          L={L}
          selectedTaskId={detailId ?? openId}
          writableListIds={writableListIds}
          isTouch={isTouch}
          onOpenTask={onOpenTask}
          sortable={sortable}
          onMoveTask={onMoveTask}
          quickAdd={quickAdd}
        >
          <TasksBoardQuickView
            task={quickTask}
            anchor={anchor}
            L={L}
            readOnly={!writable(quickTask)}
            onDelete={onDelete}
            onExpand={(taskId) => {
              setOpenId(null);
              setDetailId(taskId);
            }}
            onClose={() => setOpenId(null)}
          >
            {quickTask
              ? renderDetail(
                  quickTask,
                  <TasksBoardQuickViewFooter
                    L={L}
                    onOpen={() => {
                      setOpenId(null);
                      setDetailId(quickTask.id);
                    }}
                  />,
                )
              : null}
          </TasksBoardQuickView>
        </TasksBoard>
      </section>
      <TasksBoardDetail
        task={detailTask}
        L={L}
        readOnly={!writable(detailTask)}
        onDelete={onDelete}
        onClose={() => setDetailId(null)}
      >
        {detailTask
          ? renderDetail(
              detailTask,
              <TasksThreadSection
                key={`${detailTask.id}:${detailTask.taskListId}`}
                task={detailTask}
                canPost={writable(detailTask)}
                session={session}
              />,
            )
          : null}
      </TasksBoardDetail>
    </div>
  );
}
