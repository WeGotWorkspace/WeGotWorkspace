import type { UserAvatarPresence } from "@/lib/models/user-presence";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { avatarColorForUserId } from "@/user-avatar/src/user-avatar-color";
import "@/user-avatar/src/sidebar-user-avatar.css";

export type SidebarUserAvatarProps = {
  displayName: string;
  /** Username, for the per-user palette: the same colour as the person's mark elsewhere. */
  username: string;
  /** The live online dot; omit while presence is unknown. */
  presence?: UserAvatarPresence;
};

/** A person's small avatar with the online dot, for a sidebar row (Tasks' Assigned to, Meet's DMs). */
export function SidebarUserAvatar({ displayName, username, presence }: SidebarUserAvatarProps) {
  return (
    // Decorative: the row's label is the name; the initials would only repeat it.
    <span aria-hidden className="contents">
      <UserAvatar
        compact
        size="xs"
        className="sidebar-user-avatar"
        displayName={displayName}
        ariaLabel={displayName}
        color={avatarColorForUserId(`u:${username.toLowerCase()}`)}
        presence={presence}
      />
    </span>
  );
}
