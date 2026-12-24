import {
  sharesTeamWithViewer,
  type CollectionSharePrincipal,
} from "@/lib/sharing/collection-share";

export const MEET_DM_CHANNEL_PREFIX = "dm:";

export type MeetDirectMessagePerson = {
  id: string;
  displayName: string;
  channelId: string;
  unreadCount?: number;
};

export function meetDirectMessageChannelId(principalId: string): string {
  return `${MEET_DM_CHANNEL_PREFIX}${principalId}`;
}

export function isMeetDirectMessageChannelId(id: string | null | undefined): boolean {
  return Boolean(id?.startsWith(MEET_DM_CHANNEL_PREFIX));
}

export function meetDirectMessagePrincipalId(channelId: string): string | null {
  if (!isMeetDirectMessageChannelId(channelId)) return null;
  const principalId = channelId.slice(MEET_DM_CHANNEL_PREFIX.length);
  return principalId || null;
}

export function meetDirectMessagePeople(
  directory: readonly CollectionSharePrincipal[] | undefined,
  options?: {
    excludeId?: string | null;
    unreadByPrincipalId?: Readonly<Record<string, number>>;
  },
): MeetDirectMessagePerson[] {
  const excludeId = options?.excludeId;
  const unread = options?.unreadByPrincipalId ?? {};
  return (directory ?? [])
    .filter(
      (principal) =>
        principal.principalType === "user" &&
        principal.id !== excludeId &&
        (sharesTeamWithViewer(principal) || principal.projectDm === true),
    )
    .map((principal) => {
      const unreadCount = unread[principal.id];
      return {
        id: principal.id,
        displayName: principal.displayName,
        channelId: meetDirectMessageChannelId(principal.id),
        unreadCount: unreadCount && unreadCount > 0 ? unreadCount : undefined,
      };
    });
}

/**
 * The DM rows a Team or Project filter keeps: the people of that Team. `members` is null
 * when the filter names no Team (All, Personal): then every DM stays.
 */
export function meetDirectMessagePeopleInTeam(
  people: readonly MeetDirectMessagePerson[],
  members: readonly { username: string }[] | null,
): MeetDirectMessagePerson[] {
  if (members === null) return [...people];
  const usernames = new Set(members.map((member) => member.username));
  return people.filter((person) => usernames.has(person.id));
}

export function findMeetDirectMessagePerson(
  people: readonly MeetDirectMessagePerson[],
  channelId: string | null,
): MeetDirectMessagePerson | null {
  if (!channelId) return null;
  return people.find((person) => person.channelId === channelId) ?? null;
}
