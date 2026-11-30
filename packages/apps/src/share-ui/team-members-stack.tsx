import { useMemo } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import type { ChatAuthorPresence } from "@/lib/models/chat-types";
import { useTeamMembers, type TeamMemberSummary } from "@/lib/teams/use-team-members";
import { useAuthorPresence } from "@/presence-core/src/use-author-presence";
import { teamMembersLabels as labels } from "@/share-ui/team-members-labels";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { PersonAvatar } from "@/user-avatar/src/person-avatar";
import { userPresenceLabel } from "@/user-avatar/src/user-presence-label";
import "@/share-ui/team-members-stack.css";

const VISIBLE = 3;
const PRESENCE_ORDER: Record<ChatAuthorPresence, number> = {
  online: 0,
  away: 1,
  pending: 2,
  offline: 3,
};

export type TeamMembersStackProps = {
  /** The Team whose place is open; null in a Personal place, where nothing shows. */
  teamSlug: string | null | undefined;
  /** The signed-in user: left out, the stack shows who else has access. */
  selfUsername?: string | null;
};

/**
 * Header stack of the people who have access through the open place's Team (Drive,
 * Docs, Sheets, Meet): up to three avatars, online first, then +N with everyone in a
 * menu. Hidden on phones and in Personal places.
 */
export function TeamMembersStack({ teamSlug, selfUsername }: TeamMembersStackProps) {
  const isMobile = useIsMobile();
  const members = useTeamMembers(isMobile ? null : teamSlug);
  const presence = useAuthorPresence();

  const sorted = useMemo(() => {
    const self = selfUsername?.toLowerCase();
    const statusOf = (member: TeamMemberSummary): ChatAuthorPresence =>
      presence?.[member.username] ?? "offline";
    return members
      .filter((member) => member.username.toLowerCase() !== self)
      .sort(
        (a, b) =>
          PRESENCE_ORDER[statusOf(a)] - PRESENCE_ORDER[statusOf(b)] ||
          a.displayName.localeCompare(b.displayName),
      );
  }, [members, presence, selfUsername]);

  if (isMobile || sorted.length === 0) return null;
  const visible = sorted.slice(0, VISIBLE);
  const rest = sorted.length - visible.length;
  const statusOf = (member: TeamMemberSummary) =>
    presence ? (presence[member.username] ?? "offline") : undefined;

  return (
    <div className="team-members-stack" aria-label={labels.stackHeading} role="group">
      {visible.map((member) => (
        <PersonAvatar
          key={member.username}
          displayName={member.displayName}
          username={member.username}
          presence={statusOf(member)}
          tooltip
          tooltipTriggerClassName="team-members-stack__avatar"
        />
      ))}
      {rest > 0 ? (
        // A read-only list: the people are information here, not actions.
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="team-members-stack__more"
              aria-label={labels.stackMore(rest)}
            >
              +{rest}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={10}
            collisionPadding={16}
            frost
            aria-label={labels.stackHeading}
            className="team-members-stack__list w-64 p-1.5"
          >
            <p className="team-members-stack__list-heading">{labels.stackHeading}</p>
            <ul>
              {sorted.map((member) => {
                const status = userPresenceLabel(statusOf(member));
                return (
                  <li key={member.username} className="team-members-stack__list-row">
                    <PersonAvatar
                      displayName={member.displayName}
                      username={member.username}
                      presence={statusOf(member)}
                    />
                    <span className="team-members-stack__list-name">{member.displayName}</span>
                    {status ? (
                      <span className="team-members-stack__list-status">{status}</span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
