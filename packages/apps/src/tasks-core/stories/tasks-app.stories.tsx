import type { Meta, StoryObj } from "@storybook/react-vite";
import { createSharedTasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import { TasksWorkspace } from "@/tasks-core/src/tasks-workspace";
import { withDarkTheme } from "@/branding-playground/dark-theme-story";
import type { Task } from "@/lib/models/tasks-types";
import { tasksViewPrefs } from "@/tasks-core/src/tasks-view-prefs";
import { tasksStoryOperations } from "@/tasks-core/stories/tasks-story-shared";

const meta: Meta<typeof TasksWorkspace> = {
  title: "Features/Tasks",
  component: TasksWorkspace,
  parameters: {
    layout: "fullscreen",
  },
  args: {
    operations: tasksStoryOperations,
  },
};

export default meta;
type Story = StoryObj<typeof TasksWorkspace>;

/** Chrome Default lives under Themes/Tasks — shared-list layout. */
export const SharedWithMe: Story = {
  args: {
    ...createSharedTasksAppBootstrap(),
  },
};

const boardData = createSharedTasksAppBootstrap();

/** The board in the real workspace; patches land on the task they name, as the server does. */
export const Board: Story = {
  args: {
    ...boardData,
    operations: {
      ...tasksStoryOperations,
      patchTask: async (taskId, patch) => {
        const existing = boardData.data.tasks.find((task) => task.id === taskId) as Task;
        return { ...existing, ...patch } as Task;
      },
    },
  },
  beforeEach: () => {
    const before = tasksViewPrefs.read();
    tasksViewPrefs.patch({ viewMode: "board" });
    return () => {
      tasksViewPrefs.write(before ?? {});
    };
  },
};

export const BoardDark: Story = { ...Board, decorators: [withDarkTheme] };
