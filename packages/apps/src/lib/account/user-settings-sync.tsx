import { wgwLiveApiEnabled, wgwSignedInUsername, wgwUserSettingsRead } from "@/lib/api/wgw/http";
import type { SharedAccountRead } from "@/lib/api/wgw/shared-account-read";
import { useLivePull } from "@/lib/live/use-live-pull";
import type { JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";

/**
 * Keeps the shared `UserSettings` answer current for the live shell (#3221): a `UserSettings`
 * push ring reads it again once per browser (the other tabs find the stored copy for that
 * state), and every subscriber hears a value that moved. While push is healthy this is the only
 * thing that reads the settings again; an idle tab sends none. Renders nothing.
 */
export function UserSettingsSync({
  read = wgwUserSettingsRead,
  enabled = wgwLiveApiEnabled() && wgwSignedInUsername() !== null,
  hub,
}: {
  read?: Pick<SharedAccountRead, "refreshForState">;
  enabled?: boolean;
  /** The push hub; tests pass a fake one. */
  hub?: JmapPushHubLike | null;
}) {
  useLivePull(
    "UserSettings",
    async ({ states }) => {
      const state = states.UserSettings;
      if (!state) return;
      return (await read.refreshForState(state)).ok;
    },
    { enabled, hub },
  );
  return null;
}
