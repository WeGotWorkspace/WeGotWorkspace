import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import type { Task } from "@/lib/models/tasks-types";
import { subtaskRelatedTo, taskSubtaskParts } from "@/lib/models/task-subtasks";
import { defaultTasksLabels as L } from "@/tasks-core/src/tasks-labels";
import { TasksParentLink, TasksSubtasksSection } from "@/tasks-core/src/tasks-subtasks-section";

function task(uid: string, parentUid?: string, extra: Partial<Task> = {}): Task {
  return {
    "@type": "Task",
    id: `id-${uid}`,
    taskListId: "inbox",
    uid,
    title: uid,
    ...(parentUid ? { relatedTo: subtaskRelatedTo(parentUid) } : {}),
    ...extra,
  } as Task;
}

function renderSection(overrides: Partial<Parameters<typeof TasksSubtasksSection>[0]> = {}) {
  const props = {
    L,
    subtasks: [task("draft", "p", { workflowStatus: "completed" }), task("send", "p")],
    canMutate: () => true,
    onToggleComplete: vi.fn(),
    onOpen: vi.fn(),
    onDelete: vi.fn(),
    onAdd: vi.fn(),
    ...overrides,
  };
  render(
    <TooltipProvider>
      <TasksSubtasksSection {...props} />
    </TooltipProvider>,
  );
  return props;
}

describe("TasksSubtasksSection", () => {
  it("lists the subtasks with their progress", () => {
    renderSection();
    expect(screen.getByRole("heading", { name: "Subtasks" })).toBeTruthy();
    expect(screen.getByLabelText("1 of 2 subtasks done").textContent).toBe("1/2");
    expect(screen.getByRole("button", { name: "Open draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open send" })).toBeTruthy();
  });

  it("ticks, opens and deletes a subtask", () => {
    const props = renderSection();
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark complete: send" }));
    expect(props.onToggleComplete).toHaveBeenCalledWith("id-send");
    fireEvent.click(screen.getByRole("button", { name: "Open send" }));
    expect(props.onOpen).toHaveBeenCalledWith("id-send");
    fireEvent.click(screen.getByRole("button", { name: "Delete send" }));
    expect(props.onDelete).toHaveBeenCalledWith("id-send");
  });

  it("adds a subtask on Enter and clears the field", () => {
    const props = renderSection();
    const field = screen.getByRole("textbox", { name: "Add a subtask" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "  File invoice " } });
    fireEvent.submit(field.closest("form")!);
    expect(props.onAdd).toHaveBeenCalledWith("File invoice");
    expect(field.value).toBe("");
  });

  it("holds the add field while the task is not saved yet", () => {
    const props = renderSection({ addWaiting: true });
    const field = screen.getByRole("textbox", { name: "Add a subtask" }) as HTMLInputElement;
    expect(field.disabled).toBe(true);
    fireEvent.submit(field.closest("form")!);
    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it("shows nothing for a read-only task without subtasks", () => {
    const { container } = render(
      <TasksSubtasksSection
        L={L}
        subtasks={[]}
        canMutate={() => false}
        onToggleComplete={vi.fn()}
        onOpen={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("leaves out delete and disables the box on a read-only subtask", () => {
    renderSection({ canMutate: () => false, onAdd: undefined });
    expect(screen.queryByRole("button", { name: "Delete send" })).toBeNull();
    expect(
      (screen.getByRole("checkbox", { name: "Mark complete: send" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("taskSubtaskParts", () => {
  const all = [task("p"), task("a", "p"), task("b", "p"), task("g", "a")];

  it("gives a top-level task its children and lets it add", () => {
    const parts = taskSubtaskParts({ task: all[0]!, allTasks: all, writable: true });
    expect(parts.subtasks.map((t) => t.uid)).toEqual(["a", "b"]);
    expect(parts.parent).toBeNull();
    expect(parts.canAdd).toBe(true);
  });

  it("gives a subtask its parent and no add field", () => {
    const parts = taskSubtaskParts({ task: all[1]!, allTasks: all, writable: true });
    expect(parts.parent?.uid).toBe("p");
    expect(parts.subtasks.map((t) => t.uid)).toEqual(["g"]);
    expect(parts.canAdd).toBe(false);
  });

  it("waits for a task that is still being created", () => {
    const pending = task("x", undefined, { id: "pending-1" });
    expect(
      taskSubtaskParts({ task: pending, allTasks: [pending], writable: true }).addWaiting,
    ).toBe(true);
  });
});

describe("TasksParentLink", () => {
  it("opens the parent", () => {
    const onOpen = vi.fn();
    render(
      <TasksParentLink
        L={L}
        parent={task("p", undefined, { title: "Ship invoice" })}
        onOpen={onOpen}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ship invoice" }));
    expect(onOpen).toHaveBeenCalledWith("id-p");
  });
});
