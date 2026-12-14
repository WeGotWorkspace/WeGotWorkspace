import { describe, expect, it } from "vitest";
import {
  DRIVE_FOLDER_PICKER_ROOT,
  buildDriveFolderPickerBreadcrumbs,
  buildDriveViewBreadcrumbs,
  buildSharedOnlyFolderBreadcrumbs,
} from "@/drive-core/src/drive-breadcrumbs";
import { driveLabels } from "@/drive-core/src/drive-labels";

describe("Team drive root crumb", () => {
  it("labels the Groups root Teams in the folder view", () => {
    expect(buildDriveViewBreadcrumbs({ type: "folder", path: "Groups" }, driveLabels)).toEqual([
      { label: "Teams", path: null },
    ]);
  });

  it("labels the Groups root Teams in the folder picker and keeps the path key", () => {
    expect(buildDriveFolderPickerBreadcrumbs("Groups", driveLabels)).toEqual([
      { label: driveLabels.folderPickerDrivesRoot, path: DRIVE_FOLDER_PICKER_ROOT },
      { label: "Teams", path: "Groups" },
    ]);
  });

  it("names a team drive in the folder picker by its root label", () => {
    expect(
      buildDriveFolderPickerBreadcrumbs("Groups/design/specs", driveLabels, {
        "Groups/design": "Design",
      }),
    ).toEqual([
      { label: driveLabels.folderPickerDrivesRoot, path: DRIVE_FOLDER_PICKER_ROOT },
      { label: "Design", path: "Groups/design" },
      { label: "specs", path: "Groups/design/specs" },
    ]);
  });
});

describe("driveLabels.accessViaTeam", () => {
  it("says Team for access that comes from a team grant", () => {
    expect(driveLabels.accessViaTeam("design")).toBe("Team: design");
  });
});

describe("folder crumbs for someone from outside (Epic #2840)", () => {
  const roots = ["Users/alice/Client", "Users/alice/Client/Inner"];

  it("start at Shared with me and hide the owner's drive above the shared folder", () => {
    expect(
      buildSharedOnlyFolderBreadcrumbs(
        "Users/alice/Client/Plans",
        ["Users/alice/Client"],
        "Shared with me",
      ),
    ).toEqual([
      { label: "Shared with me", path: "Shared with me" },
      { label: "Client", path: "Users/alice/Client" },
      { label: "Plans", path: "Users/alice/Client/Plans" },
    ]);
  });

  it("use the deepest shared folder the open folder lies in", () => {
    expect(
      buildSharedOnlyFolderBreadcrumbs("Users/alice/Client/Inner/a", roots, "Shared with me"),
    ).toEqual([
      { label: "Shared with me", path: "Shared with me" },
      { label: "Inner", path: "Users/alice/Client/Inner" },
      { label: "a", path: "Users/alice/Client/Inner/a" },
    ]);
  });

  it("show only the open folder before the shared folders have loaded", () => {
    expect(buildSharedOnlyFolderBreadcrumbs("Users/alice/Client", [], "Shared with me")).toEqual([
      { label: "Shared with me", path: "Shared with me" },
      { label: "Client", path: "Users/alice/Client" },
    ]);
  });
});
