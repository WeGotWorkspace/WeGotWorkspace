import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TasksDetailViewProps } from "@/tasks-core/src/tasks-detail-view";
import { defaultTasksLabels } from "@/tasks-core/src/tasks-labels";

const chunk = vi.hoisted(() => ({ fail: false }));

function mockChunk() {
  vi.doMock("@/tasks-core/src/tasks-detail-chunk", () => {
    if (chunk.fail) throw new Error("offline");
    return {
      TasksDetailView: ({ task }: { task: { title: string } }) => <p>detail {task.title}</p>,
      TasksThreadSection: () => <p>comments</p>,
    };
  });
}

const props = {
  task: { id: "t1", title: "Buy milk" },
  L: defaultTasksLabels,
} as unknown as TasksDetailViewProps;

async function importLoader() {
  return Promise.all([
    import("@/tasks-core/src/tasks-detail-pane"),
    import("@/tasks-core/src/tasks-detail-loader"),
  ]).then(([pane, loader]) => ({ ...pane, ...loader }));
}

describe("tasks-detail-pane", () => {
  beforeEach(() => {
    vi.resetModules();
    chunk.fail = false;
    mockChunk();
  });
  afterEach(cleanup);

  it("renders the pane directly once its chunk has loaded", async () => {
    const { TasksDetailPane, TasksThreadPane } = await importLoader();
    const first = render(
      <>
        <TasksDetailPane {...props} />
        <TasksThreadPane task={{ id: "t1", taskListId: "l1" }} canPost session={null as never} />
      </>,
    );
    expect(await screen.findByText("detail Buy milk")).toBeTruthy();
    expect(screen.getByText("comments")).toBeTruthy();
    first.unmount();

    // The next open does not go through Suspense: the pane is there in the same render.
    render(<TasksDetailPane {...props} />);
    expect(screen.getByText("detail Buy milk")).toBeTruthy();
  });

  it("preloads the chunk so the first open renders directly", async () => {
    const { TasksDetailPane, loadTasksDetail } = await importLoader();
    await act(() => loadTasksDetail().then(() => undefined));
    render(<TasksDetailPane {...props} />);
    expect(screen.getByText("detail Buy milk")).toBeTruthy();
  });

  it("says so when the chunk cannot load, and tries again on the next open", async () => {
    chunk.fail = true;
    const { TasksDetailPane } = await importLoader();
    const first = render(<TasksDetailPane {...props} />);
    expect(await screen.findByText(defaultTasksLabels.detailLoadFailed)).toBeTruthy();
    first.unmount();

    chunk.fail = false;
    vi.resetModules();
    mockChunk();
    render(<TasksDetailPane {...props} />);
    expect(await screen.findByText("detail Buy milk")).toBeTruthy();
  });
});
