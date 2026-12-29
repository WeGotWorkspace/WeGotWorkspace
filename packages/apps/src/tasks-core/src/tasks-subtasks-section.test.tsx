import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import type { Task } from "@/lib/models/tasks-types";
import {
  parentCandidates,
  subtaskRelatedTo,
  taskSubtaskParts,
  withParentUid,
} from "@/lib/models/task-subtasks";
import { defaultTasksLabels as L } from "@/tasks-core/src/tasks-labels";
import { TasksParentSelect, TasksSubtasksSection } from "@/tasks-core/src/tasks-subtasks-section";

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

describe("parentCandidates", () => {
  it("offers open top-level tasks of the same list, never the task itself", () => {
    const me = task("me");
    const open = task("open");
    const done = task("done", undefined, { workflowStatus: "completed" });
    const child = task("child", "open");
    const other = task("other", undefined, { taskListId: "team" });
    expect(parentCandidates(me, [me, open, done, child, other]).map((t) => t.uid)).toEqual([
      "open",
    ]);
  });

  it("puts the current parent first, also when it is done", () => {
    const parent = task("p", undefined, { workflowStatus: "completed" });
    const me = task("me", "p");
    const open = task("open");
    expect(parentCandidates(me, [open, parent, me]).map((t) => t.uid)).toEqual(["p", "open"]);
  });

  it("offers nothing to a task with subtasks of its own (one level)", () => {
    const me = task("me");
    expect(parentCandidates(me, [me, task("kid", "me"), task("open")])).toEqual([]);
  });

  it("gives a read-only task no options", () => {
    const me = task("me");
    expect(
      taskSubtaskParts({ task: me, allTasks: [me, task("open")], writable: false }).parentOptions,
    ).toEqual([]);
  });
});

describe("withParentUid", () => {
  it("swaps the parent and keeps other relations", () => {
    const sibling = { "@type": "Relation", relation: { sibling: true } } as const;
    const me = task("me", "old", {});
    me.relatedTo = { ...me.relatedTo, sib: sibling };
    expect(withParentUid(me, "new")).toEqual({ sib: sibling, ...subtaskRelatedTo("new") });
    expect(withParentUid(me, null)).toEqual({ sib: sibling });
  });

  it("keeps the other keys of a relation when the parent changes", () => {
    const me = task("me");
    me.relatedTo = {
      P: { "@type": "Relation", relation: { parent: true, finishtostart: true } },
    } as Task["relatedTo"];
    expect(withParentUid(me, "Q")).toEqual({
      P: { "@type": "Relation", relation: { finishtostart: true } },
      ...subtaskRelatedTo("Q"),
    });
    expect(withParentUid(me, null)).toEqual({
      P: { "@type": "Relation", relation: { finishtostart: true } },
    });
  });

  it("merges parent into an existing relation of the new parent", () => {
    const me = task("me");
    me.relatedTo = { Q: { "@type": "Relation", relation: { sibling: true } } } as Task["relatedTo"];
    expect(withParentUid(me, "Q")).toEqual({
      Q: { "@type": "Relation", relation: { sibling: true, parent: true } },
    });
  });

  it("is null when no relation is left", () => {
    expect(withParentUid(task("me", "old"), null)).toBeNull();
  });
});

describe("TasksParentSelect", () => {
  it("shows the parent, or None", () => {
    const parent = task("p", undefined, { title: "Ship invoice" });
    const { rerender } = render(
      <TasksParentSelect L={L} options={[parent]} parentUid="p" onChange={vi.fn()} />,
    );
    expect(screen.getByRole("combobox", { name: "Subtask of" }).textContent).toContain(
      "Ship invoice",
    );
    rerender(<TasksParentSelect L={L} options={[parent]} parentUid={null} onChange={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Subtask of" }).textContent).toContain("None");
  });

  /** Tasks whose title reads are counted: a read means its option rendered. */
  function countedOptions(titles: string[]) {
    const reads = new Map<string, number>();
    const options = titles.map((title) => {
      const base = task(title.toLowerCase());
      return Object.defineProperty({ ...base }, "title", {
        get: () => {
          reads.set(title, (reads.get(title) ?? 0) + 1);
          return title;
        },
      }) as Task;
    });
    return { options, reads };
  }

  it("renders no other task's option while closed, focused or not (#3267)", () => {
    const { options, reads } = countedOptions(["Alpha", "Beta", "Zeta"]);
    render(<TasksParentSelect L={L} options={options} parentUid="beta" onChange={vi.fn()} />);
    fireEvent.focus(screen.getByRole("combobox", { name: "Subtask of" }));
    expect(reads.get("Alpha")).toBeUndefined();
    expect(reads.get("Zeta")).toBeUndefined();
    expect(reads.get("Beta")).toBeGreaterThan(0);
  });

  it("keeps typeahead on the focused, closed trigger", () => {
    const { options, reads } = countedOptions(["Alpha", "Beta", "Zeta"]);
    const onChange = vi.fn();
    render(<TasksParentSelect L={L} options={options} parentUid={null} onChange={onChange} />);
    const trigger = screen.getByRole("combobox", { name: "Subtask of" });
    fireEvent.focus(trigger);
    fireEvent.keyDown(trigger, { key: "z" });
    expect(onChange).toHaveBeenCalledWith("zeta");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("option")).toEqual([]);
  });

  it("opens with Space again once the typeahead buffer has timed out", () => {
    vi.useFakeTimers();
    try {
      const { options } = countedOptions(["Alpha", "Zeta"]);
      render(<TasksParentSelect L={L} options={options} parentUid={null} onChange={vi.fn()} />);
      const trigger = screen.getByRole("combobox", { name: "Subtask of" });
      fireEvent.focus(trigger);
      fireEvent.keyDown(trigger, { key: "z" });
      vi.advanceTimersByTime(5000);
      fireEvent.keyDown(trigger, { key: " " });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets the typeahead buffer when the menu opens, like Radix", () => {
    vi.useFakeTimers();
    try {
      const { options } = countedOptions(["Alpha", "Zeta"]);
      render(<TasksParentSelect L={L} options={options} parentUid={null} onChange={vi.fn()} />);
      const trigger = screen.getByRole("combobox", { name: "Subtask of" });
      fireEvent.focus(trigger);
      fireEvent.keyDown(trigger, { key: "z" });
      fireEvent.keyDown(trigger, { key: "Enter" });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      fireEvent.keyDown(trigger, { key: " " });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("cycles through tasks sharing a letter on a repeated key, like Radix", () => {
    const { options } = countedOptions(["Alpha", "Apple", "Avocado"]);
    const onChange = vi.fn();
    const { rerender } = render(
      <TasksParentSelect L={L} options={options} parentUid={null} onChange={onChange} />,
    );
    const trigger = screen.getByRole("combobox", { name: "Subtask of" });
    const press = (parentUid: string | null) => {
      fireEvent.keyDown(trigger, { key: "a" });
      rerender(
        <TasksParentSelect L={L} options={options} parentUid={parentUid} onChange={onChange} />,
      );
    };
    press("alpha");
    expect(onChange).toHaveBeenLastCalledWith("alpha");
    press("apple");
    expect(onChange).toHaveBeenLastCalledWith("apple");
    press("avocado");
    expect(onChange).toHaveBeenLastCalledWith("avocado");
    // wraps around from the last match
    fireEvent.keyDown(trigger, { key: "a" });
    expect(onChange).toHaveBeenLastCalledWith("alpha");
  });

  it("skips the current parent on a single letter and wraps", () => {
    const { options } = countedOptions(["Alpha", "Apple"]);
    const onChange = vi.fn();
    render(<TasksParentSelect L={L} options={options} parentUid="alpha" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Subtask of" }), { key: "a" });
    expect(onChange).toHaveBeenCalledWith("apple");
  });

  it("lists every candidate when opened with the mouse", () => {
    const { options } = countedOptions(["Alpha", "Beta", "Zeta"]);
    render(<TasksParentSelect L={L} options={options} parentUid={null} onChange={vi.fn()} />);
    // jsdom has no pointer capture; Radix reads it on a pointer press.
    const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "hasPointerCapture");
    HTMLElement.prototype.hasPointerCapture = () => false;
    onTestFinished(() => {
      if (had) Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", had);
      else delete (HTMLElement.prototype as { hasPointerCapture?: unknown }).hasPointerCapture;
    });
    fireEvent.pointerDown(screen.getByRole("combobox", { name: "Subtask of" }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "None",
      "Alpha",
      "Beta",
      "Zeta",
    ]);
  });

  it("lists every candidate when opened from the keyboard", () => {
    const { options } = countedOptions(["Alpha", "Beta", "Zeta"]);
    render(<TasksParentSelect L={L} options={options} parentUid={null} onChange={vi.fn()} />);
    const trigger = screen.getByRole("combobox", { name: "Subtask of" });
    fireEvent.focus(trigger);
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "None",
      "Alpha",
      "Beta",
      "Zeta",
    ]);
  });

  it("opens the parent from the button next to the field", () => {
    const parent = task("p", undefined, { title: "Ship invoice" });
    const onOpenParent = vi.fn();
    render(
      <TooltipProvider>
        <TasksParentSelect
          L={L}
          options={[parent]}
          parentUid="p"
          onChange={vi.fn()}
          onOpenParent={onOpenParent}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open parent: Ship invoice" }));
    expect(onOpenParent).toHaveBeenCalled();
  });
});
