import { describe, expect, it, vi } from "vitest";
import { TagBatchPartialError } from "@/lib/tags/tag-batch-error";
import { revertTagWrites, sendTagWrites, type TagWrite } from "@/lib/tags/tag-writes";

const writes: TagWrite[] = [
  { path: "/a", undoDelta: { tagsRemove: ["x"] } },
  { path: "/b", undoDelta: { tagsRemove: ["x"] } },
];

describe("tag writes (#2402)", () => {
  it("marks only the items that landed when a batch is partly applied, and rethrows", async () => {
    const failure = new TagBatchPartialError(new Map([["/a", ["x"]]]), new Error("no"));
    const ops = { setTags: vi.fn(), setTagsBulk: vi.fn().mockRejectedValue(failure) };
    const mark = vi.fn();
    await expect(sendTagWrites(ops, writes, { tagsAdd: ["x"] }, undefined, mark)).rejects.toBe(
      failure,
    );
    expect(mark.mock.calls).toEqual([["/a"]]);
  });

  it("marks every item after a whole batch lands", async () => {
    const ops = { setTags: vi.fn(), setTagsBulk: vi.fn().mockResolvedValue(undefined) };
    const mark = vi.fn();
    await sendTagWrites(ops, writes, { tagsAdd: ["x"] }, undefined, mark);
    expect(mark.mock.calls).toEqual([["/a"], ["/b"]]);
  });

  it("reverts only the completed items", async () => {
    const ops = { setTags: vi.fn(), setTagsBulk: vi.fn() };
    await revertTagWrites(ops, writes, new Set(["/a"]));
    expect(ops.setTagsBulk).not.toHaveBeenCalled();
    expect(ops.setTags).toHaveBeenCalledTimes(1);
    expect(ops.setTags).toHaveBeenCalledWith({ path: "/a", tagsRemove: ["x"] });
  });
});
