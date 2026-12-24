import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/models/tasks-types";
import { orderWrites, SORT_ORDER_STEP, sortColumnTasks } from "@/tasks-core/src/tasks-board-order";

const task = (id: string, sortOrder = 0): Task =>
  ({
    "@type": "Task",
    id,
    taskListId: "l",
    uid: id,
    title: id,
    isDraft: false,
    sortOrder,
    categories: [],
  }) as Task;

describe("sortColumnTasks", () => {
  it("puts placed cards first by their number, unplaced ones after in arrival order", () => {
    const tasks = [task("u1"), task("b", 20), task("u2"), task("a", 10)];
    expect(sortColumnTasks(tasks).map((item) => item.id)).toEqual(["a", "b", "u1", "u2"]);
  });
});

describe("orderWrites", () => {
  const column = [task("a", 1024), task("b", 2048), task("c", 3072)];

  it("writes one card: the middle of its new neighbours", () => {
    expect(orderWrites(column, "c", { targetTaskId: "b", edge: "top" })).toEqual([
      { taskId: "c", sortOrder: 1536 },
    ]);
  });

  it("goes first: half of the first card", () => {
    expect(orderWrites(column, "c", { targetTaskId: "a", edge: "top" })).toEqual([
      { taskId: "c", sortOrder: 512 },
    ]);
  });

  it("goes last: a step after the last card", () => {
    expect(orderWrites(column, "a", null)).toEqual([
      { taskId: "a", sortOrder: 3072 + SORT_ORDER_STEP },
    ]);
  });

  it("writes nothing when the card is already there", () => {
    expect(orderWrites(column, "b", { targetTaskId: "c", edge: "top" })).toEqual([]);
    expect(orderWrites(column, "c", null)).toEqual([]);
    expect(orderWrites(column, "b", { targetTaskId: "b", edge: "top" })).toEqual([]);
  });

  it("numbers the column once when neighbours have no room", () => {
    const tight = [task("a", 10), task("b", 11), task("c", 5000)];
    expect(orderWrites(tight, "c", { targetTaskId: "b", edge: "top" })).toEqual([
      { taskId: "a", sortOrder: 1024 },
      { taskId: "c", sortOrder: 2048 },
      { taskId: "b", sortOrder: 3072 },
    ]);
  });

  it("puts a card first in an unplaced column with one write: unplaced cards sort after", () => {
    const fresh = [task("a"), task("b"), task("c")];
    expect(orderWrites(fresh, "c", { targetTaskId: "a", edge: "top" })).toEqual([
      { taskId: "c", sortOrder: 1024 },
    ]);
  });

  it("numbers the column once when the card goes among cards with no place yet", () => {
    const fresh = [task("a"), task("b"), task("c")];
    expect(orderWrites(fresh, "c", { targetTaskId: "b", edge: "top" })).toEqual([
      { taskId: "a", sortOrder: 1024 },
      { taskId: "c", sortOrder: 2048 },
      { taskId: "b", sortOrder: 3072 },
    ]);
  });

  it("puts a card from another column into place", () => {
    const other = task("x", 99);
    expect(orderWrites(column, other.id, { targetTaskId: "b", edge: "bottom" })).toEqual([
      { taskId: "x", sortOrder: 2560 },
    ]);
  });

  it("starts an empty column", () => {
    expect(orderWrites([], "x", null)).toEqual([{ taskId: "x", sortOrder: SORT_ORDER_STEP }]);
  });
});
