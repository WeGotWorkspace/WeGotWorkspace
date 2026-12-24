import { describe, expect, it } from "vitest";
import {
  APP_SWITCH_PRODUCT_APPS,
  appSwitchAppAtPath,
  appSwitchProductApps,
  appSwitchUtilityApps,
  appSwitchUtilityAppsFor,
  orderedAppSwitchApps,
} from "@/app-switch-button/src/app-switch-menu-apps";
import { orderedWorkspaceHomeApps } from "@/wegotworkspace/src/wegotworkspace-home-apps";
describe("app switch / home chrome order", () => {
  it("lists product apps alphabetically by display name", () => {
    expect(APP_SWITCH_PRODUCT_APPS.map((app) => app.id)).toEqual([
      "calendar",
      "contacts",
      "docs",
      "drive",
      "mail",
      "meet",
      "notes",
      "sheets",
      "tasks",
    ]);
  });

  it("includes Admin when the user has admin capability", () => {
    expect(appSwitchUtilityApps(true).map((app) => app.id)).toEqual(["admin", "settings"]);
  });

  it("hides Admin when the user lacks admin capability", () => {
    expect(appSwitchUtilityApps(false).map((app) => app.id)).toEqual(["settings"]);
  });

  it("puts Admin and Settings after alphabetical product apps", () => {
    expect(orderedAppSwitchApps(true).map((app) => app.id)).toEqual([
      "calendar",
      "contacts",
      "docs",
      "drive",
      "mail",
      "meet",
      "notes",
      "sheets",
      "tasks",
      "admin",
      "settings",
    ]);
  });

  it("keeps the home grid in the same order as the app switch", () => {
    expect(orderedWorkspaceHomeApps(() => {}).map((app) => app.id)).toEqual(
      orderedAppSwitchApps(true).map((app) => app.id),
    );
  });
});

describe("someone from outside (Epic #2840)", () => {
  it("switches between Docs, Drive and Sheets only", () => {
    expect(appSwitchProductApps(true).map((app) => app.id)).toEqual(["docs", "drive", "sheets"]);
    expect(appSwitchProductApps(false)).toBe(APP_SWITCH_PRODUCT_APPS);
  });

  it("has no Settings or Admin", () => {
    expect(appSwitchUtilityAppsFor(true, true)).toEqual([]);
    expect(appSwitchUtilityAppsFor(false, false).map((app) => app.id)).toEqual(["settings"]);
  });
});

describe("a Project collaborator (#2841 chunk G)", () => {
  it("has every app but Contacts and Mail", () => {
    expect(appSwitchProductApps(true, true).map((app) => app.id)).toEqual([
      "calendar",
      "docs",
      "drive",
      "meet",
      "notes",
      "sheets",
      "tasks",
    ]);
  });

  it("keeps Settings, never Admin", () => {
    expect(appSwitchUtilityAppsFor(true, true, true).map((app) => app.id)).toEqual(["settings"]);
  });
});

describe("the app a path belongs to", () => {
  it("finds the app for its page and for pages below it", () => {
    expect(appSwitchAppAtPath("/notes")?.id).toBe("notes");
    expect(appSwitchAppAtPath("/notes/all/x")?.id).toBe("notes");
  });

  it("does not match a longer name or an unknown path", () => {
    expect(appSwitchAppAtPath("/notesy")).toBeUndefined();
    expect(appSwitchAppAtPath("/nowhere")).toBeUndefined();
  });
});
