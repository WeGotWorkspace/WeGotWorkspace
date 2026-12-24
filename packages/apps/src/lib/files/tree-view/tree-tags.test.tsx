/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import Dexie from "dexie";
import { afterEach, describe, expect, it } from "vitest";
import { fullDriveMyRights } from "@/lib/api/mock/drive-bootstrap";
import type { WgwDriveDirectoryEntry } from "@/lib/api/wgw/types";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { driveEntryRowFromEntry } from "@/lib/offline/drive/drive-directory-offline-store";
import { notifyDriveRemoteChange } from "@/lib/offline/drive/drive-file-node-push";
import { driveEntriesTable } from "@/lib/offline/drive/drive-schema";
import type { DriveEntryArea } from "@/lib/offline/drive/drive-tree-rows";
import { rowInView } from "@/lib/files/tree-view/tree-view-predicates";
import { queryFileTreeTags, queryFileTreeView } from "@/lib/files/tree-view/tree-view-query";
import { useFileTreeTags } from "@/lib/files/tree-view/use-file-tree-tags";

afterEach(cleanup);

let counter = 0;
function freshUser(): string {
  counter += 1;
  return `tagger${counter}`;
}

async function put(username: string, path: string, area: DriveEntryArea, tags?: string[]) {
  const name = path.split("/").pop() ?? "";
  const entry: WgwDriveDirectoryEntry = {
    type: "file",
    path: `/${path}`,
    name,
    size: 1,
    time: 1,
    permissions: 0,
    myRights: fullDriveMyRights,
    ...(tags ? { tags } : {}),
  };
  await driveEntriesTable(offlineDbForAccount(offlineAccountKeyFromUsername(username))).put(
    driveEntryRowFromEntry(entry, area),
  );
}

describe("the tag view of the file tree (#2402)", () => {
  it("rowInView matches a tag, case-insensitively, outside Trash", () => {
    const row = {
      id: "users/a/x.md",
      parentPath: "users/a",
      type: "file" as const,
      area: "home" as const,
      tags: ["client-a"],
    };
    expect(rowInView(row, { kind: "tag", tag: "Client-A" })).toBe(true);
    expect(rowInView(row, { kind: "tag", tag: "other" })).toBe(false);
    expect(rowInView({ ...row, area: "trash" }, { kind: "tag", tag: "client-a" })).toBe(false);
    expect(rowInView({ ...row, tags: undefined }, { kind: "tag", tag: "client-a" })).toBe(false);
  });

  it("lists the tags in use, sorted, leaving out Trash and hidden folders", async () => {
    const user = freshUser();
    await put(user, `users/${user}/a.md`, "home", ["review", "client-a"]);
    await put(user, `users/${user}/b.md`, "home", ["client-a"]);
    await put(user, `groups/team/c.md`, "group", ["team-only"]);
    await put(user, `users/${user}/.Trash/gone.md`, "trash", ["only-in-trash"]);
    await put(user, `users/${user}/.notes/n.md`, "home", ["note-tag"]);
    await put(user, `users/${user}/untagged.md`, "home");

    expect(await queryFileTreeTags(user)).toEqual(["client-a", "review", "team-only"]);
  });

  it("the hook reads again when the drive cache changes", async () => {
    const user = freshUser();
    const { result } = renderHook(() => useFileTreeTags(user));
    await waitFor(() => expect(result.current).toEqual([]));

    await put(user, `users/${user}/a.md`, "home", ["fresh"]);
    act(() => notifyDriveRemoteChange(user));
    await waitFor(() => expect(result.current).toEqual(["fresh"]));
  });

  it("the hook opens no device database for an external account", async () => {
    const user = freshUser();
    window.localStorage.setItem("wgw.api.account_origin", "guest");
    try {
      const databasesBefore = (await indexedDB.databases()).length;
      const { result } = renderHook(() => useFileTreeTags(user));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(result.current).toEqual([]);
      expect((await indexedDB.databases()).length).toBe(databasesBefore);
    } finally {
      window.localStorage.removeItem("wgw.api.account_origin");
    }
  });

  it("backfills tags on a database already past the tags version", async () => {
    const user = freshUser();
    // As an install that already took Meet chat's version 60: no `*tags` index, so the
    // version-36 upgrade never runs when the real registrations reopen it.
    const legacy = new Dexie(`wgw-offline-${offlineAccountKeyFromUsername(user)}`);
    legacy.version(60).stores({
      meta: "key",
      outbox: "id, domain, createdAt",
      drive_entries: "id, parentPath, type, modifiedAt, nodeId, uploadId, ext, area",
    });
    const entry: WgwDriveDirectoryEntry = {
      type: "file",
      path: `/users/${user}/old.md`,
      name: "old.md",
      size: 1,
      time: 1,
      permissions: 0,
      myRights: fullDriveMyRights,
      tags: ["client-a"],
    };
    const { tags: _tags, ...untagged } = driveEntryRowFromEntry(entry, "home");
    await legacy.table("drive_entries").put(untagged);
    legacy.close();

    expect(await queryFileTreeTags(user)).toEqual(["client-a"]);
    const view = await queryFileTreeView(user, { kind: "tag", tag: "client-a" }, undefined, true);
    expect(view.rows.map((row) => row.name)).toEqual(["old.md"]);
  });
});

describe("the tag list narrowed to an app's files (#2402)", () => {
  it("lists only tags of files the filter keeps", async () => {
    const user = freshUser();
    await put(user, `users/${user}/doc.md`, "home", ["in-docs"]);
    await put(user, `users/${user}/photo.png`, "home", ["only-drive"]);

    expect(await queryFileTreeTags(user, { extensions: ["md"], filesOnly: true })).toEqual([
      "in-docs",
    ]);
    expect(await queryFileTreeTags(user)).toEqual(["in-docs", "only-drive"]);
  });
});
