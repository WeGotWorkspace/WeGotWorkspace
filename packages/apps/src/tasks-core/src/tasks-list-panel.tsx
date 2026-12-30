import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown, CircleDashed, Pencil } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { Input } from "@/ui/input";
import { ViewHeader } from "@/view-header/src/view-header";
import { RefreshSpinIcon } from "@/refresh-spin/src/refresh-spin-icon";
import { bindItemDragHandlers } from "@/list-item/src/use-delegated-list-item-events";
import { WorkspaceList } from "@/workspace-list/src/workspace-list";
import type { SubtaskProgress } from "@/lib/models/task-subtasks";
import type { Task, TaskList } from "@/lib/models/tasks-types";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import { canWriteTaskList, taskListDotColor } from "@/lib/models/task-lists";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { TasksListRow } from "@/tasks-core/src/tasks-list-row";
import { TasksViewToggle, type TasksViewMode } from "@/tasks-core/src/tasks-view-toggle";
import { TasksFilterMenu } from "@/tasks-core/src/tasks-filter-menu";
import type { PriorityFilterSlug } from "@/tasks-core/src/tasks-priority";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";
import "@/tasks-core/src/tasks-list-panel.css";

const taskKey = (task: Task) => task.id;
/**
 * A row's pitch (row plus gap) before it is measured, at a 16px root: title and
 * meta lines, plus two lines of notes excerpt when the task has notes. Measured rows
 * correct the rest (a one-line excerpt, another root size or zoom).
 */
const TASKS_ROW_ESTIMATE_PX = 76.875;
const TASKS_ROW_WITH_NOTES_ESTIMATE_PX = 119.375;
const taskRowEstimate = (task: Task) =>
  task.description?.trim() ? TASKS_ROW_WITH_NOTES_ESTIMATE_PX : TASKS_ROW_ESTIMATE_PX;

export type TasksListPanelProps = {
  L: TasksUILabels;
  /** The other lists are still loading: an empty view may just not have its tasks yet. */
  loadingRest?: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  viewLabel: string;
  /** Rows to show (view, header filter and search already applied). */
  displayTasks: Task[];
  /** Done / total subtasks per parent task id (#1415). */
  subtaskProgress?: ReadonlyMap<string, SubtaskProgress>;
  exitingTaskIds: ReadonlySet<string>;
  taskLists: TaskList[];
  activeId: string;
  selectedIds: string[];
  selectionMode: boolean;
  isTouch: boolean;
  searchQuery: string;
  setSearchQuery: (value: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** The header filter (status and priority segments). */
  statusFilter: ReadonlySet<TaskWorkflowStatus>;
  priorityFilter: ReadonlySet<PriorityFilterSlug>;
  statusFilterApplies: boolean;
  onToggleStatusFilter: (status: TaskWorkflowStatus) => void;
  onTogglePriorityFilter: (slug: PriorityFilterSlug) => void;
  listRefreshing: boolean;
  onRefreshList?: () => void;
  /** A notice above the list (sync failed). */
  notice?: ReactNode;
  canCreate: boolean;
  /**
   * The lists a new task can go to, when the view does not say (a colleague's "Assigned to"
   * view): a menu beside the quick add field. An empty list means none is shared with them.
   */
  quickAddLists?: readonly { id: string; name: string; color?: string | null }[];
  quickAddListId?: string;
  onQuickAddListChange?: (listId: string) => void;
  /** Replaces the placeholder (e.g. no list is shared with this person). */
  quickAddPlaceholder?: string;
  quickAddRef: RefObject<HTMLInputElement | null>;
  onQuickAdd: (title: string) => void;
  /** A click on a row: open it, or with Cmd/Shift (or in selection mode) select it. */
  handleSelect: (taskId: string, event: ReactMouseEvent) => void;
  /** A long-press: start selecting from this row. */
  enterSelectionFor: (taskId: string) => void;
  /** The shared floating selection bar (phone). */
  selectionBar?: ReactNode;
  onToggleComplete: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onTaskExitAnimationEnd: (taskId: string) => void;
  itemDragHandlers: (id: string) => Record<string, unknown>;
  isItemDragging: (id: string) => boolean;
  /** The List / Board switch in the header; without it there is none. */
  viewMode?: TasksViewMode;
  onViewModeChange?: (mode: TasksViewMode) => void;
  /** Set only on a tag view: opens the rename dialog for that tag (#2935). */
  onEditTag?: () => void;
};

type TasksPaneHeaderProps = Pick<
  TasksListPanelProps,
  | "L"
  | "sidebarOpen"
  | "onToggleSidebar"
  | "viewLabel"
  | "statusFilter"
  | "priorityFilter"
  | "statusFilterApplies"
  | "onToggleStatusFilter"
  | "onTogglePriorityFilter"
  | "listRefreshing"
  | "onRefreshList"
  | "searchQuery"
  | "setSearchQuery"
  | "searchInputRef"
  | "viewMode"
  | "onViewModeChange"
  | "onEditTag"
> & { count: number; countLabel: string; searchHidden: boolean };

/** The pane header the list and the board share: title, count, view switch, filters, search. */
export function TasksPaneHeader({
  L,
  sidebarOpen,
  onToggleSidebar,
  viewLabel,
  count,
  countLabel,
  statusFilter,
  priorityFilter,
  statusFilterApplies,
  onToggleStatusFilter,
  onTogglePriorityFilter,
  listRefreshing,
  onRefreshList,
  searchQuery,
  setSearchQuery,
  searchInputRef,
  searchHidden,
  viewMode,
  onViewModeChange,
  onEditTag,
}: TasksPaneHeaderProps) {
  return (
    <ViewHeader
      sidebarOpen={sidebarOpen}
      onToggleSidebar={onToggleSidebar}
      title={viewLabel}
      // Before the title, as Calendar's presentation switch: it stays put when the view changes.
      titlePrefix={
        viewMode && onViewModeChange ? (
          <TasksViewToggle value={viewMode} onChange={onViewModeChange} L={L} />
        ) : undefined
      }
      titleSuffix={
        <span className="view-header__title-count" aria-label={countLabel}>
          ({count})
        </span>
      }
      actions={
        <div className="tasks-list-panel__header-actions flex items-center gap-2">
          {onEditTag ? (
            <IconButton
              label={L.editTag}
              onClick={onEditTag}
              icon={<Pencil className="size-4" />}
              size="md"
              variant="outline"
            />
          ) : null}
          <TasksFilterMenu
            L={L}
            statusFilter={statusFilter}
            priorityFilter={priorityFilter}
            statusApplies={statusFilterApplies}
            onToggleStatus={onToggleStatusFilter}
            onTogglePriority={onTogglePriorityFilter}
          />
          {onRefreshList ? (
            <IconButton
              label={L.refreshList}
              onClick={onRefreshList}
              disabled={listRefreshing}
              icon={<RefreshSpinIcon spinning={listRefreshing} className="size-4" />}
              size="md"
              variant="outline"
            />
          ) : null}
        </div>
      }
      searchPlaceholder={L.searchPlaceholder}
      searchValue={searchQuery}
      onSearchInput={setSearchQuery}
      searchInputRef={searchInputRef}
      searchHidden={searchHidden}
    />
  );
}

/**
 * The Tasks list column, built like `NotesListPanel`: the pane header with the
 * count, actions and the floating search; a quick add field; the rows.
 */
export function TasksListPanel({
  L,
  loadingRest = false,
  sidebarOpen,
  onToggleSidebar,
  viewLabel,
  displayTasks,
  subtaskProgress,
  exitingTaskIds,
  taskLists,
  activeId,
  selectedIds,
  selectionMode,
  isTouch,
  searchQuery,
  setSearchQuery,
  searchInputRef,
  statusFilter,
  priorityFilter,
  statusFilterApplies,
  onToggleStatusFilter,
  onTogglePriorityFilter,
  listRefreshing,
  onRefreshList,
  notice,
  canCreate,
  quickAddLists,
  quickAddListId,
  onQuickAddListChange,
  quickAddPlaceholder,
  quickAddRef,
  onQuickAdd,
  handleSelect,
  enterSelectionFor,
  selectionBar,
  onToggleComplete,
  onDeleteTask,
  onTaskExitAnimationEnd,
  itemDragHandlers,
  isItemDragging,
  viewMode,
  onViewModeChange,
  onEditTag,
}: TasksListPanelProps) {
  const multiSelecting = selectionMode || selectedIds.length > 1;
  const count = multiSelecting ? selectedIds.length : displayTasks.length;
  const countLabel = multiSelecting ? L.listSelected(count) : L.listTasks(count);
  return {
    header: (
      <TasksPaneHeader
        L={L}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={onToggleSidebar}
        viewLabel={viewLabel}
        count={count}
        countLabel={countLabel}
        statusFilter={statusFilter}
        priorityFilter={priorityFilter}
        statusFilterApplies={statusFilterApplies}
        onToggleStatusFilter={onToggleStatusFilter}
        onTogglePriorityFilter={onTogglePriorityFilter}
        listRefreshing={listRefreshing}
        onRefreshList={onRefreshList}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        searchInputRef={searchInputRef}
        searchHidden={multiSelecting}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        onEditTag={onEditTag}
      />
    ),
    listTop: (
      <>
        {notice}
        <TasksQuickAdd
          L={L}
          disabled={!canCreate}
          inputRef={quickAddRef}
          onAdd={onQuickAdd}
          lists={quickAddLists}
          listId={quickAddListId}
          onListChange={onQuickAddListChange}
          placeholder={quickAddPlaceholder}
        />
      </>
    ),
    listContent: (
      <TasksListRows
        L={L}
        displayTasks={displayTasks}
        subtaskProgress={subtaskProgress}
        exitingTaskIds={exitingTaskIds}
        taskLists={taskLists}
        activeId={activeId}
        selectedIds={selectedIds}
        selectionMode={selectionMode}
        isTouch={isTouch}
        handleSelect={handleSelect}
        enterSelectionFor={enterSelectionFor}
        onToggleComplete={onToggleComplete}
        onDeleteTask={onDeleteTask}
        onTaskExitAnimationEnd={onTaskExitAnimationEnd}
        itemDragHandlers={itemDragHandlers}
        isItemDragging={isItemDragging}
      />
    ),
    hasItems: count > 0,
    emptyLabel: loadingRest ? L.tasksLoading : L.emptyList,
    floatingActionBar: selectionBar,
  };
}

/** "Create a task…": a title only; the rest is set in the detail pane. */
export function TasksQuickAdd({
  L,
  disabled,
  inputRef,
  onAdd,
  lists,
  listId,
  onListChange,
  placeholder,
}: {
  L: TasksUILabels;
  disabled: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onAdd: (title: string) => void;
  lists?: TasksListPanelProps["quickAddLists"];
  listId?: string;
  onListChange?: (listId: string) => void;
  placeholder?: string;
}) {
  const [title, setTitle] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setTitle("");
  };
  return (
    <form className="tasks-list-panel__quick-add" onSubmit={submit}>
      <CircleDashed className="tasks-list-panel__quick-add-icon" aria-hidden />
      <Input
        ref={inputRef}
        size="lg"
        className="tasks-list-panel__quick-add-input"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder={placeholder ?? L.quickAddPlaceholder}
        aria-label={L.quickAddLabel}
        disabled={disabled}
        enterKeyHint="done"
      />
      {lists && lists.length > 0 && onListChange ? (
        <TasksQuickAddListMenu L={L} lists={lists} listId={listId} onChange={onListChange} />
      ) : null}
      {/* Enter submits; the button is for screen readers and keeps the form submittable. */}
      <Button type="submit" className="sr-only" disabled={disabled || !title.trim()}>
        {L.addTaskButton}
      </Button>
    </form>
  );
}

/** The list a quick-added task goes to: an icon-only menu (the list's dot and a chevron) at the end of the field. */
function TasksQuickAddListMenu({
  L,
  lists,
  listId,
  onChange,
}: {
  L: TasksUILabels;
  lists: NonNullable<TasksListPanelProps["quickAddLists"]>;
  listId?: string;
  onChange: (listId: string) => void;
}) {
  const current = lists.find((list) => list.id === listId) ?? lists[0]!;
  // Nothing to pick (a list is selected in the sidebar): the field shows its list, disabled.
  if (lists.length <= 1) {
    return (
      <IconButton
        type="button"
        variant="ghost"
        size="sm"
        disabled
        className="tasks-list-panel__quick-add-list"
        label={`${L.quickAddListLabel}: ${current.name}`}
        icon={
          <span className="tasks-list-panel__quick-add-mark" aria-hidden>
            <span
              className="tasks-list-panel__quick-add-dot"
              style={{ backgroundColor: taskListDotColor(current) }}
            />
          </span>
        }
      />
    );
  }
  return (
    <DropdownMenu
      align="end"
      items={lists.map((list) => ({
        id: list.id,
        label: list.name,
        icon: (
          <span
            className="tasks-list-panel__quick-add-dot"
            style={{ backgroundColor: taskListDotColor(list) }}
            aria-hidden
          />
        ),
        checked: list.id === current.id,
        onClick: () => onChange(list.id),
      }))}
      trigger={
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="tasks-list-panel__quick-add-list"
          label={`${L.quickAddListLabel}: ${current.name}`}
          icon={
            <span className="tasks-list-panel__quick-add-mark" aria-hidden>
              <span
                className="tasks-list-panel__quick-add-dot"
                style={{ backgroundColor: taskListDotColor(current) }}
              />
              <ChevronDown className="size-3.5" />
            </span>
          }
        />
      }
    />
  );
}

function TasksListRows({
  L,
  displayTasks,
  subtaskProgress,
  exitingTaskIds,
  taskLists,
  activeId,
  selectedIds,
  selectionMode,
  isTouch,
  handleSelect,
  enterSelectionFor,
  onToggleComplete,
  onDeleteTask,
  onTaskExitAnimationEnd,
  itemDragHandlers,
  isItemDragging,
}: Pick<
  TasksListPanelProps,
  | "L"
  | "displayTasks"
  | "subtaskProgress"
  | "exitingTaskIds"
  | "taskLists"
  | "activeId"
  | "selectedIds"
  | "selectionMode"
  | "isTouch"
  | "handleSelect"
  | "enterSelectionFor"
  | "onToggleComplete"
  | "onDeleteTask"
  | "onTaskExitAnimationEnd"
  | "itemDragHandlers"
  | "isItemDragging"
>) {
  // Rows are memoized per task: hand them handlers that keep their identity.
  const handlersRef = useRef({ onToggleComplete, onDeleteTask, onTaskExitAnimationEnd });
  handlersRef.current = { onToggleComplete, onDeleteTask, onTaskExitAnimationEnd };
  const toggleComplete = useCallback((id: string) => handlersRef.current.onToggleComplete(id), []);
  const deleteTask = useCallback((id: string) => handlersRef.current.onDeleteTask(id), []);
  const exitAnimationEnd = useCallback(
    (id: string) => handlersRef.current.onTaskExitAnimationEnd(id),
    [],
  );

  const listsById = useMemo(() => new Map(taskLists.map((list) => [list.id, list])), [taskLists]);
  const multiSelect = selectionMode || selectedIds.length > 1;
  // As in Notes: only the single open task paints as active.
  const paintActiveId = !multiSelect && selectedIds.includes(activeId) ? activeId : "";

  // Called only for the rows the list mounts (#1641 step d).
  const renderTask = useCallback(
    (task: Task) => {
      const taskList = listsById.get(task.taskListId);
      return (
        <TasksListRow
          task={task}
          L={L}
          taskList={taskList}
          taskLists={taskLists}
          subtasks={subtaskProgress?.get(task.id)}
          canMutate={canWriteTaskList(taskList)}
          isTouch={isTouch}
          isExiting={exitingTaskIds.has(task.id)}
          dragging={isItemDragging(task.id)}
          onToggleComplete={toggleComplete}
          onDeleteTask={deleteTask}
          onExitAnimationEnd={exitAnimationEnd}
        />
      );
    },
    [
      L,
      deleteTask,
      exitAnimationEnd,
      exitingTaskIds,
      isItemDragging,
      isTouch,
      listsById,
      subtaskProgress,
      taskLists,
      toggleComplete,
    ],
  );
  // The keyboard cursor stays mounted, and so does a row on its way out: its exit
  // animation must end, or the task never leaves the list.
  const pinnedKeys = useMemo(
    () => [...(activeId ? [activeId] : []), ...exitingTaskIds],
    [activeId, exitingTaskIds],
  );

  return (
    <WorkspaceList
      className="tasks-list-panel__list"
      items={displayTasks}
      getKey={taskKey}
      renderItem={renderTask}
      estimateSize={taskRowEstimate}
      pinnedKeys={pinnedKeys}
      isTouch={isTouch}
      activeId={paintActiveId}
      selectedIds={selectedIds}
      selectionMode={multiSelect}
      onItemClick={handleSelect}
      onItemLongPress={enterSelectionFor}
      {...bindItemDragHandlers(itemDragHandlers)}
    />
  );
}
