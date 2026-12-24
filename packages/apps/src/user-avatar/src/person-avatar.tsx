import type { UserAvatarPresence } from "@/lib/models/user-presence";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { personAvatarTooltip } from "@/user-avatar/src/user-presence-label";
import { avatarColorForUserId } from "@/user-avatar/src/user-avatar-color";

export type PersonAvatarProps = {
  displayName: string;
  /** Username, for the per-user palette: the same colour as the person's mark elsewhere. */
  username: string;
  /** The live online dot; omit while presence is unknown. */
  presence?: UserAvatarPresence;
  size?: "xs" | "sm";
  className?: string;
  /** Hover or focus shows "Name (status)". Leave off where the name is already written next to it. */
  tooltip?: boolean;
  /** Classes for the focusable wrapper the tooltip hangs on. */
  tooltipTriggerClassName?: string;
};

/** A person's chip avatar in their own colour, with the online dot: one look across the suite. */
export function PersonAvatar({
  displayName,
  username,
  presence,
  size = "xs",
  className,
  tooltip = false,
  tooltipTriggerClassName,
}: PersonAvatarProps) {
  const avatar = (
    <UserAvatar
      compact
      size={size}
      className={className}
      displayName={displayName}
      ariaLabel={displayName}
      color={avatarColorForUserId(`u:${username.toLowerCase()}`)}
      presence={presence}
    />
  );
  if (!tooltip) return avatar;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={tooltipTriggerClassName ?? "inline-flex rounded-md"} tabIndex={0}>
          {avatar}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{personAvatarTooltip(displayName, presence)}</TooltipContent>
    </Tooltip>
  );
}
