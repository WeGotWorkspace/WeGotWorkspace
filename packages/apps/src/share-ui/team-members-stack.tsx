import { useMemo } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import type { ChatAuthorPresence } from "@/lib/models/chat-types";
import { useTeamMembers, type TeamMemberSummary } from "@/lib/teams/use-team-members";
import { useAuthorPresence } from "@/lib/presence/author-presence";
import { teamMembersLabels as labels } from "@/share-ui/team-members-labels";
import { PeopleStack } from "@/share-ui/people-stack";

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
 * The people who have access through the open place's Team (Drive, Docs, Sheets, Meet), as a
 * {@link PeopleStack}: online first, yourself left out. Hidden on phones and in Personal places.
 */
export function TeamMembersStack({ teamSlug, selfUsername }: TeamMembersStackProps) {
  const isMobile = useIsMobile();
  const members = useTeamMembers(isMobile ? null : teamSlug) ?? [];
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

  if (isMobile) return null;
  return (
    <PeopleStack
      people={sorted.map((member) => ({
        ...member,
        presence: presence ? (presence[member.username] ?? "offline") : undefined,
      }))}
      heading={labels.stackHeading}
      moreLabel={labels.stackMore}
    />
  );
}
