import type { ReactNode } from "react";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { ActionBar } from "@/action-bar/src/action-bar";
import type { Task } from "@/lib/models/tasks-types";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";

type TasksDetailActionBarProps = {
  task: Task | null;
  L: TasksUILabels;
  canMutate: boolean;
  /** List / view title shown on the mobile back control. */
  backLabel: string;
  closeMobileDetail: () => void;
  onDeleteTask: (taskId: string) => void;
  /** Who else has the task open (live room only), left of the actions. */
  presence?: ReactNode;
};

/**
 * Like `NotesDetailActionBar`: back on phones, then delete. Done is the box left
 * of the title, so the bar has no complete action.
 */
export function TasksDetailActionBar({
  task,
  L,
  canMutate,
  backLabel,
  closeMobileDetail,
  onDeleteTask,
  presence,
}: TasksDetailActionBarProps) {
  if (!task) return null;
  return (
    <ActionBar
      onBack={closeMobileDetail}
      backLabel={backLabel}
      rightLeading={presence}
      rightActions={[
        {
          id: "delete",
          label: L.delete,
          onClick: canMutate ? () => onDeleteTask(task.id) : undefined,
          icon: <Trash2 />,
          disabled: !canMutate,
        },
      ]}
      rightMenuLabel="More actions"
      rightMenuIcon={<MoreHorizontal />}
    />
  );
}
