import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { withDarkTheme } from "@/branding-playground/dark-theme-story";
import { CollectionHeader } from "@/collection-layout/src/collection-layout";
import { TooltipProvider } from "@/ui/tooltip";
import { MOBILE_MEDIA_QUERY, useIsMobile } from "@/hooks/use-mobile";
import { createTasksAppBootstrap, MOCK_TASK_LIST_COLLEAGUES } from "@/lib/api/mock/tasks-bootstrap";
import type { Task, TaskListMembersResult } from "@/lib/models/tasks-types";
import { assigneeParticipant } from "@/tasks-core/src/tasks-assignees";
import { TasksBoard } from "@/tasks-core/src/tasks-board";
import { TasksBoardDetail } from "@/tasks-core/src/tasks-board-detail";
import { placeTask, type TasksBoardPlacement } from "@/tasks-core/src/tasks-board-model";
import {
  TasksBoardQuickView,
  TasksBoardQuickViewFooter,
} from "@/tasks-core/src/tasks-board-quick-view";
import { TasksDetailView } from "@/tasks-core/src/tasks-detail-view";
import { TasksThreadSection } from "@/tasks-core/src/tasks-thread-section";
import { defaultTasksLabels } from "@/tasks-core/src/tasks-labels";
import { TasksViewToggle } from "@/tasks-core/src/tasks-view-toggle";
import type { TasksTaskFormValue } from "@/tasks-core/src/tasks-task-form";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";
import { TasksStoryScope } from "@/tasks-core/stories/tasks-story-scope";
import "@/workspace-app/src/workspace-app.css";

const L = defaultTasksLabels;
const DAY = 86_400_000;
const due = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 19);
const [alex, sam, jordan] = MOCK_TASK_LIST_COLLEAGUES;

/** The mock bootstrap's tasks, plus enough more to fill three columns. */
function storyTasks(): Task[] {
  const base = createTasksAppBootstrap().data.tasks;
  const extra = (id: string, title: string, taskListId: string, rest: Partial<Task>): Task => ({
    "@type": "Task",
    id,
    taskListId,
    uid: `urn:uuid:${id}`,
    title,
    isDraft: false,
    sortOrder: 10,
    categories: [],
    ...rest,
  });
  return [
    ...base.map((task) =>
      task.id === "task-review-spec"
        ? {
            ...task,
            participants: {
              "u:alex": assigneeParticipant(alex!),
              "u:sam": assigneeParticipant(sam!),
            },
          }
        : task,
    ),
    extra("task-board-door", "Install the door closer", "default", {
      workflowStatus: "in-process",
      priority: 5,
      categories: ["client-a"],
      participants: { "u:jordan": assigneeParticipant(jordan!) },
    }),
    extra("task-board-plumber", "Call the plumber about the bathroom smell", "default", {
      workflowStatus: "needs-action",
      priority: 1,
      categories: ["waiting", "home"],
    }),
    extra("task-board-tax", "Car tax and insurance", "default", {
      workflowStatus: "needs-action",
      due: due(-60),
    }),
    extra("task-board-paper", "Recycle the paper", "work", { workflowStatus: "completed" }),
  ];
}

const loadListMembers = async (): Promise<TaskListMembersResult> => ({
  members: MOCK_TASK_LIST_COLLEAGUES,
  fromCache: false,
});

/** The board with its quick view, side panel and phone dialog, on local state. */
function TasksBoardHarness() {
  const bootstrap = useMemo(() => createTasksAppBootstrap(), []);
  const isMobile = useIsMobile();
  const [tasks, setTasks] = useState<Task[]>(storyTasks);
  const [openId, setOpenId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const writableListIds = useMemo(
    () =>
      new Set(
        bootstrap.data.taskLists
          .filter((list) => list.myRights?.mayWriteAll)
          .map((list) => list.id),
      ),
    [bootstrap],
  );
  const patch = useCallback(
    (taskId: string, change: Partial<Task>) =>
      setTasks((prev) => prev.map((task) => (task.id === taskId ? { ...task, ...change } : task))),
    [],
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
  const onMoveTask = useCallback(
    (taskId: string, status: TaskWorkflowStatus, placement: TasksBoardPlacement) =>
      setTasks((prev) => [...placeTask(prev, taskId, status, placement)]),
    [],
  );
  const [quickAddListId, setQuickAddListId] = useState("default");
  const onQuickAdd = useCallback(
    (status: NonNullable<Task["workflowStatus"]>, title: string) =>
      setTasks((prev) => [
        ...prev,
        {
          "@type": "Task",
          id: `task-new-${prev.length}`,
          taskListId: quickAddListId,
          uid: `urn:uuid:task-new-${prev.length}`,
          title,
          workflowStatus: status,
          isDraft: false,
          sortOrder: prev.length,
          categories: [],
        },
      ]),
    [quickAddListId],
  );
  const save = useCallback(
    (taskId: string, value: TasksTaskFormValue) =>
      patch(taskId, {
        title: value.title,
        description: value.description,
        taskListId: value.listId,
        workflowStatus: value.workflowStatus,
        priority: value.priority,
        due: value.due,
        participants: value.participants,
        alerts: value.alerts,
      }),
    [patch],
  );
  const toggleComplete = useCallback(
    (taskId: string) =>
      setTasks((prev) =>
        prev.map((task) =>
          task.id === taskId
            ? {
                ...task,
                workflowStatus: task.workflowStatus === "completed" ? "needs-action" : "completed",
              }
            : task,
        ),
      ),
    [],
  );
  const remove = useCallback((taskId: string) => {
    setTasks((prev) => prev.filter((task) => task.id !== taskId));
    setOpenId(null);
    setDetailId(null);
  }, []);

  const quickTask = tasks.find((task) => task.id === openId) ?? null;
  const detailTask = tasks.find((task) => task.id === detailId) ?? null;
  const writable = (task: Task | null) => task != null && writableListIds.has(task.taskListId);
  const viewerUsername = bootstrap.session.user.username ?? undefined;

  /** The one detail view, in the popover and in the side panel; only its footer differs. */
  const renderDetail = (task: Task, footer: ReactNode) => (
    <TasksDetailView
      key={task.id}
      task={task}
      L={L}
      taskLists={bootstrap.data.taskLists}
      allTaskLists={bootstrap.data.taskLists}
      readOnly={!writable(task)}
      onSave={(taskId, value) => save(taskId, value)}
      onToggleComplete={toggleComplete}
      loadListMembers={loadListMembers}
      viewerUsername={viewerUsername}
      footer={footer}
    />
  );

  return (
    <TasksStoryScope>
      <TooltipProvider>
        <div className="tasks-board-pane relative flex h-dvh min-w-0">
          <div className="flex min-w-0 flex-1 flex-col">
            <CollectionHeader>
              <div className="flex w-full items-center gap-3">
                <h2 className="m-0 text-lg font-semibold">
                  All Tasks <span className="font-normal opacity-50">({tasks.length})</span>
                </h2>
                <TasksViewToggle value="board" onChange={fn()} L={L} />
              </div>
            </CollectionHeader>
            <TasksBoard
              tasks={tasks}
              taskLists={bootstrap.data.taskLists}
              L={L}
              selectedTaskId={detailId ?? openId}
              writableListIds={writableListIds}
              isTouch={isMobile}
              onOpenTask={onOpenTask}
              onMoveTask={onMoveTask}
              quickAdd={{
                onAdd: onQuickAdd,
                lists: bootstrap.data.taskLists.filter((list) => writableListIds.has(list.id)),
                listId: quickAddListId,
                onListChange: setQuickAddListId,
              }}
            >
              <TasksBoardQuickView
                task={quickTask}
                anchor={anchor}
                L={L}
                readOnly={!writable(quickTask)}
                onDelete={remove}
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
                        commentCount={2}
                        onOpen={() => {
                          setOpenId(null);
                          setDetailId(quickTask.id);
                        }}
                      />,
                    )
                  : null}
              </TasksBoardQuickView>
            </TasksBoard>
          </div>
          <TasksBoardDetail
            task={detailTask}
            L={L}
            readOnly={!writable(detailTask)}
            onDelete={remove}
            onClose={() => setDetailId(null)}
          >
            {detailTask
              ? renderDetail(
                  detailTask,
                  <TasksThreadSection
                    key={detailTask.id}
                    task={detailTask}
                    canPost={writable(detailTask)}
                    session={bootstrap.session}
                  />,
                )
              : null}
          </TasksBoardDetail>
        </div>
      </TooltipProvider>
    </TasksStoryScope>
  );
}

const meta: Meta<typeof TasksBoardHarness> = {
  title: "Features/Tasks/Board",
  component: TasksBoardHarness,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Tasks as a board: one column per status, cards drag between columns to change the status. A click opens a quick view as a popover by the card; Open task / the arrow opens the full task in a side panel (a dialog on phones).",
      },
    },
  },
};

export default meta;
type Story = StoryObj<typeof TasksBoardHarness>;

function cardFor(canvasElement: HTMLElement, title: string): HTMLElement {
  const card = Array.from(canvasElement.querySelectorAll<HTMLElement>(".tasks-board-card")).find(
    (item) => item.querySelector(".tasks-board-card__title")?.textContent === title,
  );
  if (!card) throw new Error(`no card for ${title}`);
  return card;
}

async function playColumns(canvasElement: HTMLElement) {
  await waitFor(() => expect(canvasElement.querySelector(".tasks-board-card")).toBeTruthy());
  const names = Array.from(canvasElement.querySelectorAll(".tasks-board-column__header")).map(
    (header) => header.children[0]?.textContent,
  );
  expect(names).toEqual([L.stateNeedsAction, L.stateInProcess, L.stateCompleted, L.stateCancelled]);
  // Tags show on the card as view-only chips, A–Z; a card without tags has no chip row.
  const chips = (title: string) =>
    Array.from(cardFor(canvasElement, title).querySelectorAll(".tasks-board-card__tags .tag")).map(
      (chip) => chip.textContent,
    );
  expect(chips("Call the plumber about the bathroom smell")).toEqual(["home", "waiting"]);
  expect(chips("Car tax and insurance")).toEqual([]);
}

async function playQuickView(canvasElement: HTMLElement) {
  await playColumns(canvasElement);
  await userEvent.click(cardFor(canvasElement, "Review API spec"));
  const popover = await waitFor(() => {
    const node = within(document.body).getByRole("dialog", { name: "Review API spec" });
    expect(node).toBeTruthy();
    return node;
  });
  // The detail pane loads in its own chunk (#3274).
  expect(await within(popover).findByLabelText(L.addTaskName, {}, { timeout: 10_000 })).toHaveValue(
    "Review API spec",
  );
  expect(cardFor(canvasElement, "Review API spec")).toHaveAttribute("data-selected", "true");
  return popover;
}

export const Board: Story = { play: async ({ canvasElement }) => playColumns(canvasElement) };

export const BoardDark: Story = { decorators: [withDarkTheme], play: Board.play };

export const QuickView: Story = {
  play: async ({ canvasElement }) => {
    await playQuickView(canvasElement);
  },
};

export const QuickViewDark: Story = { decorators: [withDarkTheme], play: QuickView.play };

async function playSidePanel(canvasElement: HTMLElement) {
  const popover = await playQuickView(canvasElement);
  await userEvent.click(within(popover).getByRole("button", { name: L.boardOpenTask }));
  await waitFor(() =>
    expect(document.querySelector('.tasks-board__panel[data-open="true"]')).toBeTruthy(),
  );
  const drawer = document.querySelector<HTMLElement>(".tasks-board__panel")!;
  expect(within(drawer).getByRole("button", { name: L.boardMoreActions })).toBeTruthy();
}

export const SidePanel: Story = {
  play: async ({ canvasElement }) => playSidePanel(canvasElement),
};

export const SidePanelDark: Story = { decorators: [withDarkTheme], play: SidePanel.play };

export const PhoneDialog: Story = {
  globals: { viewport: { value: "mobile1", isRotated: false } },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector(".tasks-board-card")).toBeTruthy());
    // The test runner has no viewport frame; only a phone-wide canvas opens the dialog.
    if (!window.matchMedia(MOBILE_MEDIA_QUERY).matches) return;
    await userEvent.click(cardFor(canvasElement, "Review API spec"));
    await waitFor(() => expect(document.querySelector(".tasks-board-detail-dialog")).toBeTruthy());
  },
};

export const PhoneDialogDark: Story = { ...PhoneDialog, decorators: [withDarkTheme] };
