import type { UserAvatarPresence } from "@/lib/models/user-presence";
import { PersonAvatar } from "@/user-avatar/src/person-avatar";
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
      <PersonAvatar
        className="sidebar-user-avatar"
        displayName={displayName}
        username={username}
        presence={presence}
      />
    </span>
  );
}
