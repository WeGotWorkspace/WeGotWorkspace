import { useCallback, type ReactNode } from "react";
import type { Task, TaskList } from "@/lib/models/tasks-types";
import { canWriteTaskList } from "@/lib/models/task-lists";
import { subtaskRelatedTo, taskSubtaskParts } from "@/lib/models/task-subtasks";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import { emptyTaskForm } from "@/tasks-core/src/tasks-task-form";
import { TasksParentSelect, TasksSubtasksSection } from "@/tasks-core/src/tasks-subtasks-section";
import type { TasksMutationsState } from "@/tasks-core/src/use-tasks-mutations";

/** A task's subtask parts for its detail: the "Subtask of" field and the Subtasks section. */
export type TaskSubtasksUi = { parentField?: ReactNode; section: ReactNode };

/** Builds `TaskSubtasksUi` for an open task; `onOpen` opens a subtask where the detail is shown. */
export type TaskSubtasksUiFor = (task: Task, onOpen: (taskId: string) => void) => TaskSubtasksUi;

/**
 * The subtask parts of a task's detail (#1415), the same in the list's detail and
 * the board's quick view and side panel: worked out from every loaded task.
 */
export function useTaskSubtasksUi({
  L,
  allTasks,
  taskLists,
  mutations,
}: {
  L: TasksUILabels;
  allTasks: readonly Task[];
  taskLists: TaskList[];
  mutations: Pick<
    TasksMutationsState,
    "toggleTaskComplete" | "requestDeleteTask" | "createTaskFromForm" | "setTaskParent"
  >;
}): TaskSubtasksUiFor {
  const { toggleTaskComplete, requestDeleteTask, createTaskFromForm, setTaskParent } = mutations;
  return useCallback(
    (task, onOpen) => {
      const canWrite = (item: Task) =>
        canWriteTaskList(taskLists.find((list) => list.id === item.taskListId));
      const parts = taskSubtaskParts({ task, allTasks, writable: canWrite(task) });
      const options = parts.parentOptions.length > 0 ? parts.parentOptions : [];
      const parentField =
        options.length > 0 || parts.parent ? (
          <TasksParentSelect
            L={L}
            options={options.length > 0 ? options : [parts.parent!]}
            parentUid={parts.parent?.uid ?? null}
            disabled={options.length === 0}
            onChange={(parentUid) => setTaskParent(task.id, parentUid)}
            onOpenParent={parts.parent ? () => onOpen(parts.parent!.id) : undefined}
          />
        ) : undefined;
      const section = (
        <TasksSubtasksSection
          L={L}
          subtasks={parts.subtasks}
          canMutate={canWrite}
          onToggleComplete={toggleTaskComplete}
          onOpen={onOpen}
          onDelete={requestDeleteTask}
          addWaiting={parts.addWaiting}
          onAdd={
            parts.canAdd && task.uid
              ? (title) =>
                  void createTaskFromForm(
                    { ...emptyTaskForm(task.taskListId), title },
                    { relatedTo: subtaskRelatedTo(task.uid!) },
                  )
              : undefined
          }
        />
      );
      return { parentField, section };
    },
    [
      L,
      allTasks,
      taskLists,
      toggleTaskComplete,
      requestDeleteTask,
      createTaskFromForm,
      setTaskParent,
    ],
  );
}
