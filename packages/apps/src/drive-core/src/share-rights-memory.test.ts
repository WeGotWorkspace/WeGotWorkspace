import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { upsertDriveEntry } from "@/lib/offline/drive/drive-directory-offline-store";
import { forgetShareRights, recallShareRights, rememberShareRights } from "./share-rights-memory";

const edit = {
  mayView: true,
  mayComment: true,
  mayReview: true,
  mayEditContent: true,
  mayManageStructure: false,
  mayShare: false,
};

describe("share rights memory", () => {
  it("recalls the rights kept for a path", async () => {
    await rememberShareRights("carol", "/users/bob/budget.ycsv", edit);
    await expect(recallShareRights("carol", "users/bob/budget.ycsv/")).resolves.toEqual(edit);
    await expect(recallShareRights("dave", "/users/bob/budget.ycsv")).resolves.toBeNull();
  });

  it("falls back to the rights the Drive tree synced", async () => {
    await upsertDriveEntry("carol", {
      path: "/users/bob/plan.md",
      name: "plan.md",
      type: "file",
      size: 0,
      time: 1,
      permissions: 0,
      myRights: { ...edit, mayEditContent: false },
    });
    await expect(recallShareRights("carol", "/users/bob/plan.md")).resolves.toMatchObject({
      mayEditContent: false,
    });
  });

  it("knows nothing about a path it never saw", async () => {
    await expect(recallShareRights("carol", "/users/bob/other.md")).resolves.toBeNull();
  });

  it("after a refusal, neither the kept rights nor the Drive tree answer", async () => {
    await upsertDriveEntry("carol", {
      path: "/users/bob/gone.ycsv",
      name: "gone.ycsv",
      type: "file",
      size: 0,
      time: 1,
      permissions: 0,
      myRights: edit,
    });
    await rememberShareRights("carol", "/users/bob/gone.ycsv", edit);
    await forgetShareRights("carol", "/users/bob/gone.ycsv");
    await expect(recallShareRights("carol", "/users/bob/gone.ycsv")).resolves.toBeNull();

    // A new answer is kept again.
    await rememberShareRights("carol", "/users/bob/gone.ycsv", edit);
    await expect(recallShareRights("carol", "/users/bob/gone.ycsv")).resolves.toEqual(edit);
  });
});
