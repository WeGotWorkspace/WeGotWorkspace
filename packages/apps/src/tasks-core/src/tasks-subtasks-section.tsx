import { useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, CircleDashed, Trash2, X } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { Badge } from "@/ui/badge";
import { Checkbox } from "@/ui/checkbox";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem } from "@/ui/select";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import {
  TASK_FIELD_SELECT_CONTENT_CLASS,
  TASK_FIELD_SELECT_ITEM_CLASS,
} from "@/tasks-core/src/tasks-field-classes";
import type { Task } from "@/lib/models/tasks-types";
import { isTaskCompleted, taskListTitle } from "@/lib/models/task-fields";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import "@/tasks-core/src/tasks-subtasks.css";

export type TasksSubtasksProps = {
  /** The open task's direct children, in list order. */
  subtasks: Task[];
  /** Whether each child can be ticked or deleted (its own list's rights). */
  canMutate: (task: Task) => boolean;
  onToggleComplete: (taskId: string) => void;
  onOpen: (taskId: string) => void;
  onDelete: (taskId: string) => void;
};

/**
 * A task's subtasks (#1415), under its fields and above its comments: a done box
 * per child, its title opens it, and a field adds one. `onAdd` is left out where
 * the task cannot get subtasks (read-only, or itself a subtask); `addWaiting`
 * holds the field while the task has no server UID yet.
 */
export function TasksSubtasksSection({
  L,
  subtasks,
  canMutate,
  onToggleComplete,
  onOpen,
  onDelete,
  onAdd,
  addWaiting = false,
}: TasksSubtasksProps & {
  L: TasksUILabels;
  onAdd?: (title: string) => void;
  addWaiting?: boolean;
}) {
  const [draft, setDraft] = useState("");
  if (subtasks.length === 0 && !onAdd) return null;
  const done = subtasks.filter(isTaskCompleted).length;

  return (
    <section className="tasks-subtasks" aria-label={L.subtasksLabel}>
      <header className="tasks-subtasks__header">
        <h2 className="tasks-subtasks__heading">{L.subtasksLabel}</h2>
        {subtasks.length > 0 ? (
          <Badge
            variant="secondary"
            className="tasks-subtasks__count"
            aria-label={L.subtasksProgress(done, subtasks.length)}
          >
            {done}/{subtasks.length}
          </Badge>
        ) : null}
      </header>
      {subtasks.length > 0 ? (
        <ul className="tasks-subtasks__list">
          {subtasks.map((task) => (
            <TasksSubtaskRow
              key={task.id}
              task={task}
              L={L}
              canMutate={canMutate(task)}
              onToggleComplete={onToggleComplete}
              onOpen={onOpen}
              onDelete={onDelete}
            />
          ))}
        </ul>
      ) : null}
      {onAdd ? (
        <form
          className="tasks-subtasks__add"
          onSubmit={(event) => {
            event.preventDefault();
            const title = draft.trim();
            if (!title || addWaiting) return;
            onAdd(title);
            setDraft("");
          }}
        >
          <CircleDashed className="tasks-subtasks__add-icon" aria-hidden />
          <Input
            size="sm"
            className="tasks-subtasks__add-input"
            value={draft}
            placeholder={addWaiting ? L.addSubtaskWaiting : L.addSubtask}
            aria-label={L.addSubtask}
            disabled={addWaiting}
            onChange={(event) => setDraft(event.target.value)}
          />
        </form>
      ) : null}
    </section>
  );
}

function TasksSubtaskRow({
  task,
  L,
  canMutate,
  onToggleComplete,
  onOpen,
  onDelete,
}: Omit<TasksSubtasksProps, "subtasks" | "canMutate"> & {
  task: Task;
  L: TasksUILabels;
  canMutate: boolean;
}) {
  const completed = isTaskCompleted(task);
  const cancelled = task.workflowStatus === "cancelled";
  const title = taskListTitle(task, L.untitledTask);
  return (
    <li className="tasks-subtasks__row" data-completed={completed ? "true" : "false"}>
      <Checkbox
        mark
        icon={cancelled ? X : undefined}
        data-status={completed ? (cancelled ? "cancelled" : "completed") : undefined}
        className="tasks-subtasks__complete"
        checked={completed}
        aria-label={`${completed ? L.markIncomplete : L.markComplete}: ${title}`}
        disabled={!canMutate}
        onCheckedChange={() => onToggleComplete(task.id)}
      />
      <button
        type="button"
        className="tasks-subtasks__title"
        aria-label={L.openSubtask(title)}
        onClick={() => onOpen(task.id)}
      >
        {title}
      </button>
      {canMutate ? (
        <IconButton
          className="tasks-subtasks__delete"
          label={L.deleteSubtask(title)}
          icon={<Trash2 />}
          size="sm"
          variant="ghost"
          onClick={() => onDelete(task.id)}
        />
      ) : null}
    </li>
  );
}

const NO_PARENT = "\u0000none";

/**
 * The "Subtask of" field (#1415): puts an existing task under another task of its
 * list, or makes it a task of its own again ("None"). `options` come from
 * `parentCandidates`; `parentUid` is the current parent when it is loaded. With
 * `onOpenParent` a button next to the field opens the parent.
 */
export function TasksParentSelect({
  L,
  options,
  parentUid,
  disabled = false,
  onChange,
  onOpenParent,
}: {
  L: TasksUILabels;
  options: Task[];
  parentUid: string | null;
  disabled?: boolean;
  onChange: (parentUid: string | null) => void;
  onOpenParent?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const typed = useRef({ text: "", at: 0 });
  const current = parentUid ? options.find((task) => task.uid === parentUid) : undefined;
  const value = current?.uid ?? NO_PARENT;
  // Radix renders every item even while the menu is closed (#3267). The whole list mounts
  // only while the menu is open; otherwise just "None" and the current parent. Typeahead
  // on the closed trigger matches against `options` itself, without mounting items.
  const listed = open ? options : current ? [current] : [];
  const typeahead = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (open || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
    const buffer = typed.current;
    const now = Date.now();
    // Radix clears its search buffer 1000 ms after the last key.
    if (now - buffer.at > 1000) buffer.text = "";
    if (event.key === " " && buffer.text === "") return;
    event.preventDefault();
    buffer.text += event.key;
    buffer.at = now;
    // Same rules as Radix's findNextItem, over the menu order without mounting items.
    const items = [
      { value: NO_PARENT, text: L.noParentTask },
      ...options.flatMap((task) =>
        task.uid ? [{ value: task.uid, text: taskListTitle(task, L.untitledTask) }] : [],
      ),
    ];
    const isRepeated =
      buffer.text.length > 1 && [...buffer.text].every((c) => c === buffer.text[0]);
    const search = isRepeated ? buffer.text[0]! : buffer.text;
    const start = Math.max(
      items.findIndex((item) => item.value === value),
      0,
    );
    let wrapped = items.map((_, i) => items[(start + i) % items.length]!);
    if (search.length === 1) wrapped = wrapped.filter((item) => item.value !== value);
    const hit = wrapped.find((item) => item.text.toLowerCase().startsWith(search.toLowerCase()));
    if (!hit || hit.value === value) return;
    onChange(hit.value === NO_PARENT ? null : hit.value);
  };
  const select = (
    <Select
      value={value}
      open={open}
      onOpenChange={(next) => {
        // Radix resets its typeahead buffer when the menu opens.
        if (next) typed.current.text = "";
        setOpen(next);
      }}
      onValueChange={(next) => {
        if (next === value) return;
        onChange(next === NO_PARENT ? null : next);
      }}
      disabled={disabled}
    >
      <CollectionGhostSelectTrigger
        className="tasks-field__ghost"
        aria-label={L.subtaskOf}
        disabled={disabled}
        label={current ? taskListTitle(current, L.untitledTask) : L.noParentTask}
        onKeyDown={typeahead}
      />
      <SelectContent className={TASK_FIELD_SELECT_CONTENT_CLASS}>
        <SelectItem value={NO_PARENT} className={TASK_FIELD_SELECT_ITEM_CLASS}>
          {L.noParentTask}
        </SelectItem>
        {listed.map((task) => (
          <SelectItem key={task.id} value={task.uid!} className={TASK_FIELD_SELECT_ITEM_CLASS}>
            {taskListTitle(task, L.untitledTask)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  if (!current || !onOpenParent) return select;
  return (
    <div className="flex items-center gap-1">
      {select}
      <IconButton
        className="tasks-subtasks__parent"
        label={L.openParentTask(taskListTitle(current, L.untitledTask))}
        icon={<ArrowUpRight />}
        size="sm"
        variant="ghost"
        onClick={onOpenParent}
      />
    </div>
  );
}
