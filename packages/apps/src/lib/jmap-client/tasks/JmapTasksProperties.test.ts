import openapi from "@wgw/openapi-types/openapi.built.json";
import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/models/tasks-types";
import { taskCreateFromTask } from "@/lib/offline/tasks/tasks-patch-merge";
import { TASK_PROPERTIES, taskFromJmap } from "./JmapTasksAdapter";
import type { JmapTask } from "./types";

/** App field → the wire property it comes from; every other field keeps its name. */
const WIRE_NAME: Record<string, string> = {
  taskListId: "taskListIds",
  workflowStatus: "progress",
  progress: "percentComplete",
  categories: "keywords",
  etag: "wgw:etag",
};

/**
 * App Task fields no `Task/get` asks for, and why. A field the app starts to
 * read must move to {@link TASK_PROPERTIES}; a new schema field must land in one of the two.
 */
const NOT_REQUESTED: Record<string, string> = {
  "@type": "always Task; nothing reads it",
  isDraft: "the app writes false and never reads it",
  created: "nothing reads it",
  sequence: "server-kept iCalendar counter; nothing reads it",
  icsProps: "REST only: JMAP never sends it",
  recurrenceRulesLegacy: "REST only, read-only old-form copy (#3145)",
};

const requested = new Set<string>(TASK_PROPERTIES);
const wire = (field: string) => WIRE_NAME[field] ?? field;

/** The Task fields `read` touches, recorded through a proxy. */
function fieldsRead(read: (task: Task) => unknown): string[] {
  const seen = new Set<string>();
  const task = new Proxy({} as Task, {
    get(_target, key) {
      if (typeof key === "string") seen.add(key);
      return undefined;
    },
  });
  read(task);
  return [...seen];
}

const SAMPLE: Record<string, unknown> = {
  id: "t1",
  taskListIds: { l: true },
  "wgw:etag": '"e1"',
  keywords: { tag: true },
  progress: "needs-action",
  percentComplete: 40,
};

describe("Task/get properties (#3170)", () => {
  it("asks for every field a rescued copy is rebuilt from", () => {
    const read = fieldsRead((task) => taskCreateFromTask(task, "list"));
    expect(read.length).toBeGreaterThan(10);
    const missing = read.filter(
      (field) => !(field in NOT_REQUESTED) && !requested.has(wire(field)),
    );
    expect(missing).toEqual([]);
  });

  it("decides every field of the app's Task: asked for, or left out for a reason", () => {
    const schema = (
      openapi as unknown as { components: { schemas: Record<string, { properties: object }> } }
    ).components.schemas.Task!;
    const undecided = Object.keys(schema.properties).filter(
      (field) => !(field in NOT_REQUESTED) && !requested.has(wire(field)),
    );
    expect(undecided).toEqual([]);
    for (const field of Object.keys(NOT_REQUESTED)) expect(requested.has(wire(field))).toBe(false);
  });

  it("a task read with only those properties keeps every field the app reads", () => {
    const record = Object.fromEntries(
      TASK_PROPERTIES.map((property) => [property, SAMPLE[property] ?? null]),
    ) as unknown as JmapTask;
    const task = taskFromJmap(record) as unknown as Record<string, unknown>;
    const read = fieldsRead((t) => taskCreateFromTask(t, "list")).filter(
      (field) => !(field in NOT_REQUESTED) && field !== "taskListIds",
    );
    for (const field of [...read, "updated", "etag", "id"]) expect(task).toHaveProperty(field);
  });
});
