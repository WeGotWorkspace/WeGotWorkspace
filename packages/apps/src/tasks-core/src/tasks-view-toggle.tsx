import { Columns3, List as ListIcon } from "lucide-react";
import { SegmentedControl } from "@/segmented-control/src/segmented-control";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";

export type TasksViewMode = "list" | "board";

/**
 * List / Board: the icon-only segmented control the other view switches use
 * (`ViewModeToggle` in Calendar and Docs), with a tooltip naming each mode.
 */
export function TasksViewToggle({
  value,
  onChange,
  L,
}: {
  value: TasksViewMode;
  onChange: (value: TasksViewMode) => void;
  L: TasksUILabels;
}) {
  return (
    <SegmentedControl<TasksViewMode>
      className="tasks-view-toggle"
      aria-label={L.viewSwitchLabel}
      value={value}
      onChange={onChange}
      options={[
        { value: "list", label: L.viewList, icon: <ListIcon className="size-4" /> },
        { value: "board", label: L.viewBoard, icon: <Columns3 className="size-4" /> },
      ]}
    />
  );
}
