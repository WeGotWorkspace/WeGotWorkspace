import type { UserAvatarPresence } from "@/lib/models/user-presence";

/** The word for a presence state, as in an avatar's label and a name tooltip; null without one. */
export function userPresenceLabel(presence: UserAvatarPresence | null | undefined): string | null {
  switch (presence) {
    case "online":
      return "online";
    case "away":
      return "away";
    case "offline":
      return "offline";
    case "pending":
      return "syncing";
    default:
      return null;
  }
}

/** "Ada Lovelace (offline)", or just the name while presence is unknown. */
export function personAvatarTooltip(displayName: string, presence?: UserAvatarPresence): string {
  const status = userPresenceLabel(presence);
  return status ? `${displayName} (${status})` : displayName;
}
