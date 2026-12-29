import { describe, expect, it, expectTypeOf } from "vitest";
import type { SettingsUserSettings } from "@wgw/openapi-types/settings-types";
import { mapWgwSettingsStateToUI } from "@/lib/api/wgw/settings";
import type { WgwSettingsStateResponse } from "@/lib/api/wgw/types";
import { settingsStateFromUserSettings } from "@/lib/api/wgw/user-settings-jmap";
import type { SettingsUIData } from "@/lib/models/settings-types";
import { assertFieldMappings } from "@/lib/api/contract/contract-assert";

/** Minimal OpenAPI-shaped `UserSettings` fixture (JMAP, #3221). */
const userSettingsFixture = {
  id: "singleton",
  username: "alice",
  displayName: "Alice Example",
  email: "alice@example.test",
  origin: "local",
  projectCollaborator: false,
  groups: [
    { id: "g1", displayName: "Editors", memberCount: 3, isTeamAdmin: true },
    { id: "g2", displayName: "Readers", memberCount: 1, isTeamAdmin: false },
  ],
  isAdmin: false,
  logoutUrl: "/api/v1/auth/logout",
  mcpEnabled: true,
  mfa: { enabled: false, recoveryCodesRemaining: 0 },
} satisfies SettingsUserSettings;

/** The settings shape the apps read, built from the JMAP object. */
const settingsStateFixture = settingsStateFromUserSettings(
  userSettingsFixture,
) as unknown as WgwSettingsStateResponse;

describe("settings UI ↔ OpenAPI contract", () => {
  describe("type-level parity", () => {
    it("maps WgwSettingsStateResponse user fields 1:1 into SettingsUIData.user", () => {
      type UserFromApi = Pick<SettingsUIData["user"], keyof WgwSettingsStateResponse["user"]>;
      expectTypeOf<UserFromApi>().toEqualTypeOf<WgwSettingsStateResponse["user"]>();
    });

    it("maps WgwSettingsStateResponse group rows 1:1 into SettingsUIData.groups", () => {
      type GroupFromApi = SettingsUIData["groups"][number];
      type ApiGroup = WgwSettingsStateResponse["groups"][number];
      expectTypeOf<GroupFromApi>().toEqualTypeOf<ApiGroup>();
    });

    it("includes logoutUrl from WgwSettingsStateResponse on SettingsUIData", () => {
      expectTypeOf<SettingsUIData["logoutUrl"]>().toEqualTypeOf<
        WgwSettingsStateResponse["logoutUrl"]
      >();
    });

    it("includes mcpEnabled from WgwSettingsStateResponse on SettingsUIData", () => {
      expectTypeOf<SettingsUIData["mcpEnabled"]>().toEqualTypeOf<
        WgwSettingsStateResponse["mcpEnabled"]
      >();
    });
  });

  describe("adapter round-trip", () => {
    it("maps every required UserSettings field into SettingsUIData", () => {
      const ui = mapWgwSettingsStateToUI(settingsStateFixture);

      assertFieldMappings([
        { path: "username", api: userSettingsFixture.username, ui: ui.user.username },
        { path: "displayName", api: userSettingsFixture.displayName, ui: ui.user.displayName },
        { path: "email", api: userSettingsFixture.email, ui: ui.user.email },
        { path: "groups", api: userSettingsFixture.groups, ui: ui.groups },
        { path: "logoutUrl", api: userSettingsFixture.logoutUrl, ui: ui.logoutUrl },
        { path: "mcpEnabled", api: userSettingsFixture.mcpEnabled, ui: ui.mcpEnabled },
      ]);
    });

    it("preserves group order from the API payload", () => {
      const ui = mapWgwSettingsStateToUI(settingsStateFixture);
      expect(ui.groups.map((g) => g.id)).toEqual(["g1", "g2"]);
    });
  });
});
