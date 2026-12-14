import { describe, expect, it, vi } from "vitest";
import { fetchDriveSharedWithMeFiles } from "@/drive-core/src/drive-shared-listing";
import type { DriveUIData } from "@/lib/files/drive-types";

type Entry = DriveUIData["directory"]["files"][number];

function entry(path: string, type: "file" | "dir"): Entry {
  return { type, path, name: path.split("/").pop()!, size: 1, time: 1, permissions: 0 } as Entry;
}

function listing(location: string, files: Entry[]): DriveUIData {
  return {
    user: { username: "gst-x" } as DriveUIData["user"],
    cwd: location,
    directory: { location, files },
  };
}

describe("fetchDriveSharedWithMeFiles (Epic #2840)", () => {
  it("lists the files inside shared folders, folders below them too", async () => {
    const shareOperations = {
      listSharedWithMe: vi.fn(async () => [
        { share: { path: "/users/alice/Client" }, entry: entry("/users/alice/Client", "dir") },
        { share: { path: "/users/alice/Plan.md" }, entry: entry("/users/alice/Plan.md", "file") },
      ]),
    };
    const folders: Record<string, Entry[]> = {
      "/users/alice/Client": [
        entry("/users/alice/Client/Brief.md", "file"),
        entry("/users/alice/Client/Money", "dir"),
      ],
      "/users/alice/Client/Money": [entry("/users/alice/Client/Money/Budget.ycsv", "file")],
    };
    const operations = {
      listDirectory: vi.fn(async (at: string) => listing(at, folders[at] ?? [])),
    };
    const files = await fetchDriveSharedWithMeFiles(shareOperations as never, operations, "gst-x");
    expect(files.map((file) => file.title).sort()).toEqual([
      "Brief.md",
      "Budget.ycsv",
      "Client",
      "Money",
      "Plan.md",
    ]);
  });

  it("leaves out a folder it cannot read", async () => {
    const shareOperations = {
      listSharedWithMe: vi.fn(async () => [
        { share: { path: "/users/alice/Gone" }, entry: entry("/users/alice/Gone", "dir") },
      ]),
    };
    const operations = { listDirectory: vi.fn(async () => Promise.reject(new Error("404"))) };
    const files = await fetchDriveSharedWithMeFiles(shareOperations as never, operations, "gst-x");
    expect(files.map((file) => file.title)).toEqual(["Gone"]);
  });
});
