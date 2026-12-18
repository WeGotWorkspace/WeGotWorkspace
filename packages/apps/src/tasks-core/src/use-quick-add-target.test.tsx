import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TaskList } from "@/lib/models/tasks-types";
import { useQuickAddTarget } from "@/tasks-core/src/use-quick-add-target";

const lists = [{ id: "l1", name: "Inbox" }] as unknown as TaskList[];
const me = { username: "demo", displayName: "Demo", email: null };

function addIn(view: string) {
  const createTask = vi.fn(async () => {});
  const { result } = renderHook(() =>
    useQuickAddTarget({ view, taskLists: lists, defaultListId: "l1", me, createTask }),
  );
  result.current.add("Call back");
  return createTask.mock.calls[0]?.[0] as unknown as { categories?: string[] } | undefined;
}

describe("useQuickAddTarget tag views", () => {
  it("starts a task in a tag view with that tag", () => {
    expect(addIn("tag:client-a")?.categories).toEqual(["client-a"]);
  });

  it("keeps the tag of another app's tag view, normalized", () => {
    expect(addIn("tag:Waiting On")?.categories).toEqual(["waiting on"]);
  });

  it("adds no tag outside a tag view", () => {
    expect(addIn("state:all")?.categories ?? []).toEqual([]);
  });
});
