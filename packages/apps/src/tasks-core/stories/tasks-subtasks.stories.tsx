import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { Task } from "@/lib/models/tasks-types";
import { subtaskRelatedTo } from "@/lib/models/task-subtasks";
import { defaultTasksLabels } from "@/tasks-core/src/tasks-labels";
import { TasksParentSelect, TasksSubtasksSection } from "@/tasks-core/src/tasks-subtasks-section";
import { TasksStoryScope } from "@/tasks-core/stories/tasks-story-scope";

const L = defaultTasksLabels;

function subtask(uid: string, title: string, done = false): Task {
  return {
    "@type": "Task",
    id: uid,
    taskListId: "inbox",
    uid,
    title,
    workflowStatus: done ? "completed" : "needs-action",
    relatedTo: subtaskRelatedTo("parent"),
  } as Task;
}

const parent = {
  "@type": "Task",
  id: "parent",
  taskListId: "inbox",
  uid: "parent",
  title: "Ship invoice",
} as Task;

/** The Subtasks section of a task's detail (#1415), with local state for tick, add and delete. */
function TasksSubtasksHarness({
  initial,
  readOnly = false,
}: {
  initial: Task[];
  readOnly?: boolean;
}) {
  const [tasks, setTasks] = useState(initial);
  return (
    <TasksStoryScope variant="main">
      <div className="p-6">
        <TasksSubtasksSection
          L={L}
          subtasks={tasks}
          canMutate={() => !readOnly}
          onToggleComplete={(id) =>
            setTasks((prev) =>
              prev.map((t) =>
                t.id === id
                  ? {
                      ...t,
                      workflowStatus:
                        t.workflowStatus === "completed" ? "needs-action" : "completed",
                    }
                  : t,
              ),
            )
          }
          onOpen={() => {}}
          onDelete={(id) => setTasks((prev) => prev.filter((t) => t.id !== id))}
          onAdd={
            readOnly
              ? undefined
              : (title) => setTasks((prev) => [...prev, subtask(`new-${prev.length}`, title)])
          }
        />
      </div>
    </TasksStoryScope>
  );
}

const meta = {
  title: "Features/Tasks/Panes/Subtasks",
  component: TasksSubtasksHarness,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof TasksSubtasksHarness>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithSubtasks: Story = {
  args: {
    initial: [
      subtask("a", "Draft invoice", true),
      subtask("b", "Send invoice"),
      subtask("c", "File invoice"),
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText("1 of 3 subtasks done")).toBeInTheDocument();
    await userEvent.type(
      canvas.getByRole("textbox", { name: "Add a subtask" }),
      "Call client{Enter}",
    );
    await expect(canvas.getByRole("button", { name: "Open Call client" })).toBeInTheDocument();
  },
};

export const Empty: Story = { args: { initial: [] } };

export const ReadOnly: Story = {
  args: {
    initial: [subtask("a", "Draft invoice", true), subtask("b", "Send invoice")],
    readOnly: true,
  },
};

/** The "Subtask of" field of a task's detail: pick a parent of the same list, or None. */
function TasksParentFieldHarness() {
  const [parentUid, setParentUid] = useState<string | null>("parent");
  const other = { ...parent, id: "other", uid: "other", title: "Plan offsite" } as Task;
  return (
    <TasksStoryScope variant="main">
      <div className="p-6">
        <TasksParentSelect
          L={L}
          options={[parent, other]}
          parentUid={parentUid}
          onChange={setParentUid}
        />
      </div>
    </TasksStoryScope>
  );
}

export const ParentField: StoryObj = {
  render: () => <TasksParentFieldHarness />,
};
