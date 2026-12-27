import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSettingsAppBootstrap } from "@/lib/api/mock/settings-bootstrap";
import { registerBuiltinSettings } from "@/settings-core/src/register-builtin-settings";
import { resetSettingsRegistryForTests } from "@/settings-core/src/settings-registry";
import { useSettingsController } from "@/settings-core/src/use-settings-controller";

vi.mock("@/hooks/use-run-with-app-toast", () => ({
  useRunWithAppToast: () => async (work: () => Promise<unknown>) => work(),
}));

function bootstrapData(mcpEnabled: boolean) {
  return createSettingsAppBootstrap({
    data: { ...createSettingsAppBootstrap().data, mcpEnabled },
  }).data;
}

describe("useSettingsController MCP kill-switch", () => {
  beforeEach(() => {
    resetSettingsRegistryForTests();
    registerBuiltinSettings();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  });

  afterEach(() => {
    resetSettingsRegistryForTests();
  });

  it("omits the assistants section when MCP is disabled", () => {
    const { result } = renderHook(() =>
      useSettingsController({
        data: bootstrapData(false),
        initialSection: "assistants",
      }),
    );

    expect(result.current.sidebarGroups.account.map((section) => section.id)).toEqual([
      "profile",
      "memberships",
      "security",
    ]);
    expect(result.current.sidebarGroups.connections.map((section) => section.id)).toEqual([
      "incoming-email",
    ]);
    expect(result.current.sidebarGroups.device.map((section) => section.id)).toEqual([
      "offline",
      "appearance",
      "diagnostics",
    ]);
    expect(result.current.sidebarGroups.about.map((section) => section.id)).toEqual(["about"]);
    // The order of the app rail.
    expect(result.current.sidebarGroups.apps.map((section) => section.id)).toEqual([
      "notes",
      "calendar",
      "contacts",
      "tasks",
      "docs",
      "meet",
      "mail",
    ]);
    expect(result.current.section).toBe("profile");
    expect(result.current.currentSection.id).toBe("profile");
  });

  it("keeps assistants selected when MCP is enabled", () => {
    const { result } = renderHook(() =>
      useSettingsController({
        data: bootstrapData(true),
        initialSection: "assistants",
      }),
    );

    expect(result.current.section).toBe("assistants");
    expect(result.current.currentSection.id).toBe("assistants");
  });

  it("ignores selecting assistants when MCP is disabled", () => {
    const { result } = renderHook(() =>
      useSettingsController({
        data: bootstrapData(false),
      }),
    );

    act(() => {
      result.current.selectSection("assistants");
    });

    expect(result.current.section).toBe("profile");
    expect(result.current.currentSection.id).toBe("profile");
  });
});
