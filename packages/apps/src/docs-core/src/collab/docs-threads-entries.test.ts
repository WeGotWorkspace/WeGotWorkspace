import { describe, expect, it } from "vitest";
import { fakeEntry } from "@/lib/jmap-client/threads/mock/fake-threads-jmap";
import { docsFileThreadsFromEntries } from "./docs-threads-entries";

const PATH = "/users/bob/docs/plan.md";

describe("docsFileThreadsFromEntries (#3224)", () => {
  it("defaults a root's null Docs properties and leaves out orphan replies", () => {
    const threads = docsFileThreadsFromEntries([
      fakeEntry({ id: "T1", subjectType: "file", subjectId: PATH, body: null }),
      fakeEntry({ id: "R9", kind: "reply", parentId: "missing", subjectId: PATH }),
    ]);

    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      id: "T1",
      path: PATH,
      anchorText: "",
      resolved: false,
      archived: false,
      messages: [{ id: "T1", body: "" }],
    });
  });
});
