import { beforeEach, describe, expect, it, vi } from "vitest";
import { JmapSetItemError } from "@/lib/jmap-client";
import { TagBatchPartialError } from "@/lib/tags/tag-batch-error";
import { setFileNodesTags } from "@/lib/api/wgw/drive-jmap-tags";

const setFileNodes = vi.fn();

vi.mock("@/lib/api/wgw/drive-jmap", () => ({
  driveJmapSession: vi.fn(async () => ({ accountId: "acc", fileNodes: { setFileNodes } })),
  fetchDriveUser: vi.fn(async () => ({ username: "alice" })),
  resolveFileNodeId: vi.fn(async () => "unused"),
}));

describe("setFileNodesTags partial failures (#2402)", () => {
  beforeEach(() => {
    setFileNodes.mockReset();
  });

  it("reports the items a rejected chunk still applied", async () => {
    setFileNodes.mockImplementation(async () => {
      throw new JmapSetItemError(
        "update",
        "idB",
        { type: "forbidden" },
        { updated: { idA: { tags: ["x"] } }, notUpdated: { idB: { type: "forbidden" } } },
      );
    });
    const error = await setFileNodesTags(
      [
        { path: "/a", nodeId: "idA" },
        { path: "/b", nodeId: "idB" },
      ],
      { tagsAdd: ["x"] },
      undefined,
    ).catch((caught) => caught);
    expect(error).toBeInstanceOf(TagBatchPartialError);
    expect([...error.applied]).toEqual([["/a", ["x"]]]);
  });

  it("keeps the first chunk when a later chunk fails with a plain error", async () => {
    const items = Array.from({ length: 201 }, (_, i) => ({ path: `/f${i}`, nodeId: `id${i}` }));
    setFileNodes.mockImplementationOnce(async (args: { update: Record<string, unknown> }) => ({
      updated: Object.fromEntries(Object.keys(args.update).map((id) => [id, { tags: ["x"] }])),
    }));
    setFileNodes.mockRejectedValueOnce(new Error("HTTP 503"));
    const error = await setFileNodesTags(items, { tagsAdd: ["x"] }, undefined).catch(
      (caught) => caught,
    );
    expect(error).toBeInstanceOf(TagBatchPartialError);
    expect(error.applied.size).toBe(200);
    expect(error.applied.has("/f0")).toBe(true);
    expect(error.applied.has("/f200")).toBe(false);
  });

  it("rethrows a plain error when nothing landed", async () => {
    setFileNodes.mockImplementation(async () => {
      throw new Error("HTTP 503");
    });
    await expect(
      setFileNodesTags([{ path: "/a", nodeId: "idA" }], { tagsAdd: ["x"] }, undefined),
    ).rejects.toThrow("HTTP 503");
  });
});
