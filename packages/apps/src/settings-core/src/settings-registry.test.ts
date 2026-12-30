import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerBuiltinSettings } from "@/settings-core/src/register-builtin-settings";
import {
  getSettingsPanel,
  panelForApp,
  panelsForNav,
  preloadSettingsPanel,
  registerPanel,
  registerSlice,
  resetSettingsRegistryForTests,
  slicesFor,
} from "@/settings-core/src/settings-registry";

describe("settings-registry", () => {
  beforeEach(() => {
    resetSettingsRegistryForTests();
  });

  afterEach(() => {
    resetSettingsRegistryForTests();
  });

  it("preloads every slice of a panel, and only that panel's", async () => {
    const calendar = vi.fn(() => Promise.resolve());
    const shared = vi.fn(() => Promise.reject(new Error("chunk gone")));
    const tasks = vi.fn(() => Promise.resolve());
    registerSlice({ id: "a", panelIds: ["calendar"], render: () => null, preload: calendar });
    registerSlice({
      id: "b",
      panelIds: ["calendar", "tasks"],
      render: () => null,
      preload: shared,
    });
    registerSlice({ id: "c", panelIds: ["tasks"], render: () => null, preload: tasks });
    registerSlice({ id: "d", panelIds: ["calendar"], render: () => null });
    // A failed chunk does not reject: the panel shows that when it renders.
    await expect(preloadSettingsPanel("calendar")).resolves.toBeUndefined();
    expect(calendar).toHaveBeenCalledTimes(1);
    expect(shared).toHaveBeenCalledTimes(1);
    expect(tasks).not.toHaveBeenCalled();
  });

  it("hides a panel when zero slices are reachable", () => {
    registerPanel({
      id: "empty-app",
      label: "Empty",
      description: "",
      icon: null,
      group: "apps",
    });
    expect(panelsForNav({}).map((panel) => panel.id)).not.toContain("empty-app");
  });

  it("hides a slice when its gate is not === true", () => {
    registerPanel({
      id: "gated",
      label: "Gated",
      description: "",
      icon: null,
      group: "apps",
    });
    registerSlice({
      id: "gated-slice",
      panelIds: ["gated"],
      reachable: (ctx) => ctx.mcpEnabled === true,
      render: () => null,
    });
    expect(slicesFor("gated", {}).map((slice) => slice.id)).toEqual([]);
    expect(panelsForNav({}).map((panel) => panel.id)).not.toContain("gated");
    expect(slicesFor("gated", { mcpEnabled: true }).map((slice) => slice.id)).toEqual([
      "gated-slice",
    ]);
  });

  it("hides Assistants unless mcpEnabled === true", () => {
    registerBuiltinSettings();
    expect(panelsForNav({}).map((panel) => panel.id)).not.toContain("assistants");
    expect(panelsForNav({ mcpEnabled: false }).map((panel) => panel.id)).not.toContain(
      "assistants",
    );
    expect(panelsForNav({ mcpEnabled: true }).map((panel) => panel.id)).toContain("assistants");
  });

  it("keeps Calendar, Tasks, Contacts, Notes, Docs, Mail and Meet under Apps with no production Notifications panel", () => {
    registerBuiltinSettings();
    const nav = panelsForNav({});
    expect(nav.filter((panel) => panel.group === "apps").map((panel) => panel.id)).toEqual([
      "calendar",
      "tasks",
      "contacts",
      "notes",
      "docs",
      "mail",
      "meet",
    ]);
    expect(nav.map((panel) => panel.id)).not.toContain("notifications");
    expect(getSettingsPanel("notifications")).toBeUndefined();
    expect(panelForApp("calendar", {})?.id).toBe("calendar");
    expect(panelForApp("tasks", {})?.id).toBe("tasks");
    expect(panelForApp("contacts", {})?.id).toBe("contacts");
    expect(panelForApp("notes", {})?.id).toBe("notes");
    expect(panelForApp("meet", {})?.id).toBe("meet");
    expect(panelForApp("drive", {})).toBeUndefined();
    expect(panelForApp("mail", {})?.id).toBe("mail");
  });

  it("returns the same test-only dual-placement slice from two panel queries", () => {
    registerBuiltinSettings();
    registerSlice({
      id: "test-dual-notify",
      panelIds: ["calendar", "notifications"],
      render: () => null,
    });
    expect(slicesFor("calendar", {}).map((slice) => slice.id)).toContain("test-dual-notify");
    expect(slicesFor("notifications", {}).map((slice) => slice.id)).toEqual(["test-dual-notify"]);
    expect(panelsForNav({}).map((panel) => panel.id)).not.toContain("notifications");
  });

  it("throws on a foreign duplicate panel or slice id", () => {
    registerBuiltinSettings();
    expect(() =>
      registerPanel({
        id: "calendar",
        label: "Calendar",
        description: "",
        icon: null,
        group: "apps",
      }),
    ).toThrow(/already registered/);
    expect(() =>
      registerSlice({
        id: "calendar-display",
        panelIds: ["calendar"],
        render: () => null,
      }),
    ).toThrow(/already registered/);
  });

  it("treats a second registerBuiltinSettings call as a no-op", () => {
    registerBuiltinSettings();
    expect(() => registerBuiltinSettings()).not.toThrow();
    expect(getSettingsPanel("calendar")?.id).toBe("calendar");
    expect(getSettingsPanel("profile")?.needsSettingsApi).toBe(true);
    expect(getSettingsPanel("memberships")?.needsSettingsApi).toBe(true);
    expect(getSettingsPanel("assistants")?.needsSettingsApi).toBe(true);
    expect(getSettingsPanel("calendar")?.needsSettingsApi).toBeUndefined();
    expect(getSettingsPanel("tasks")?.needsSettingsApi).toBeUndefined();
    expect(getSettingsPanel("offline")?.needsSettingsApi).toBeUndefined();
  });

  it("clears the builtin flag so reset then register restores builtins", () => {
    registerBuiltinSettings();
    resetSettingsRegistryForTests();
    expect(getSettingsPanel("calendar")).toBeUndefined();
    registerBuiltinSettings();
    expect(getSettingsPanel("calendar")?.id).toBe("calendar");
    expect(panelsForNav({}).map((panel) => panel.id)).toContain("profile");
  });
});
