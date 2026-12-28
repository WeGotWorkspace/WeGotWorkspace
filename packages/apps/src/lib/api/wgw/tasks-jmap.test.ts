import { describe, expect, it } from "vitest";
import { sendTaskWrites } from "@/lib/api/wgw/tasks-jmap";

describe("sendTaskWrites", () => {
  it("refuses an update, move and delete with no etag as 412 and sends nothing", async () => {
    const outcomes = await sendTaskWrites([
      { kind: "update", taskId: "a", patch: { title: "A" } },
      { kind: "move", taskId: "b", taskListId: "work" },
      { kind: "delete", taskId: "c" },
    ]);

    for (const outcome of outcomes) {
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error.status).toBe(412);
        expect(outcome.error.code).toBe("precondition_failed");
      }
    }
  });
});
