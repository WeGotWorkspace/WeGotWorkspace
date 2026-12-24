import { CalendarDays } from "lucide-react";
import { CollectionSidebarRow } from "@/collection-sidebar/src/collection-sidebar-row";
import { SidebarUserAvatar } from "@/user-avatar/src/sidebar-user-avatar";
import type { ChatAuthorPresenceMap } from "@/lib/models/chat-types";
import { DEFAULT_MEET_CHANNEL_COLOR } from "@/lib/meetings/meet-channel-write";
import {
  leftoverMeetingStartLabel,
  meetUpcomingAdHocRoom,
  type MeetUpcomingMeeting,
} from "@/meet-core/src/meet-calendar-meeting";
import { meetCallLiveIcon } from "@/meet-core/src/meet-call-live-icon";
import type { MeetDirectMessagePerson } from "@/lib/meetings/meet-direct-messages";
import { MeetChannelKindIcon } from "@/projects-ui/src/meet-channel-kind-icon";
import { meetLabels } from "@/meet-core/src/meet-labels";
import type { MeetChannel } from "@/lib/models/meet-types";
import { meetChannelText } from "@/meet-core/src/meet-channel-label";

function channelDotColor(channel: MeetChannel): string {
  return channel.color?.trim() || DEFAULT_MEET_CHANNEL_COLOR;
}

/** Sidebar label. The hash mark is an icon; Project and Team channels keep their casing. */
function sidebarChannelLabel(channel: MeetChannel): string {
  return meetChannelText(channel);
}

function teamSuffix(teamName: string | null | undefined): string {
  return teamName ? ` · ${teamName}` : "";
}

export function MeetSidebarRowMeta({
  live,
  audioOnly,
  unreadCount,
}: {
  live?: boolean;
  audioOnly?: boolean;
  unreadCount?: number;
}) {
  if (!live && !unreadCount) return undefined;
  const LiveIcon = meetCallLiveIcon(Boolean(audioOnly));
  return (
    <span className="meet-workspace__row-meta">
      {live ? (
        <span className="meet-workspace__live" role="img" aria-label={meetLabels.liveCall}>
          <LiveIcon className="meet-workspace__live-icon" aria-hidden />
        </span>
      ) : null}
      {unreadCount ? <span className="meet-workspace__unread">{unreadCount}</span> : null}
    </span>
  );
}

export function MeetDirectMessageRows({
  people,
  selectedId,
  authorPresence,
  onSelect,
  channelHasLiveCall,
  channelCallAudioOnly,
}: {
  people: MeetDirectMessagePerson[];
  selectedId: string | null;
  authorPresence?: ChatAuthorPresenceMap;
  onSelect: (channelId: string) => void;
  channelHasLiveCall: (channelId: string) => boolean;
  channelCallAudioOnly: (channelId: string) => boolean;
}) {
  return (
    <>
      {people.map((person) => (
        <CollectionSidebarRow
          key={person.id}
          className="meet-direct-message-row"
          name={person.displayName}
          color={DEFAULT_MEET_CHANNEL_COLOR}
          selected={selectedId === person.channelId}
          onSelect={() => onSelect(person.channelId)}
          leading={
            <SidebarUserAvatar
              displayName={person.displayName}
              username={person.id}
              presence={authorPresence?.[person.id] ?? "offline"}
            />
          }
          trailing={
            <MeetSidebarRowMeta
              live={channelHasLiveCall(person.channelId)}
              audioOnly={channelCallAudioOnly(person.channelId)}
              unreadCount={person.unreadCount}
            />
          }
        />
      ))}
    </>
  );
}

export function MeetUpcomingRows({
  meetings,
  onJoin,
  onEdit,
  editLabel,
  unmatchedRoom = null,
}: {
  meetings: MeetUpcomingMeeting[];
  onJoin?: (href: string) => void;
  onEdit?: (meeting: MeetUpcomingMeeting) => void;
  editLabel?: string;
  unmatchedRoom?: string | null;
}) {
  return (
    <>
      {meetings.map((meeting) => {
        const startLabel = leftoverMeetingStartLabel(meeting);
        return (
          <CollectionSidebarRow
            key={meeting.id}
            name={meeting.title}
            color={DEFAULT_MEET_CHANNEL_COLOR}
            selected={
              unmatchedRoom != null && meetUpcomingAdHocRoom(meeting.href) === unmatchedRoom
            }
            leading={<CalendarDays className="meet-workspace__sidebar-kind-icon" aria-hidden />}
            onSelect={() => onJoin?.(meeting.href)}
            onEdit={onEdit ? () => onEdit(meeting) : undefined}
            editLabel={editLabel}
            trailing={
              <span className="meet-workspace__upcoming-time" title={startLabel}>
                {startLabel}
              </span>
            }
          />
        );
      })}
    </>
  );
}

export function MeetSidebarRows({
  channels,
  selectedId,
  onSelect,
  channelHasLiveCall,
  channelCallAudioOnly,
  startLabelForChannel,
  teamNameOf,
}: {
  /** Team chats: the Team's name to show next to a chat, or null. */
  teamNameOf?: (channel: MeetChannel) => string | null;
  channels: MeetChannel[];
  selectedId: string | null;
  onSelect: (channelId: string) => void;
  channelHasLiveCall: (channelId: string) => boolean;
  channelCallAudioOnly: (channelId: string) => boolean;
  startLabelForChannel?: (channel: MeetChannel) => string | null;
}) {
  return (
    <>
      {channels.map((channel) => {
        const startLabel = startLabelForChannel?.(channel) ?? null;
        return (
          <CollectionSidebarRow
            key={channel.id}
            name={sidebarChannelLabel(channel) + teamSuffix(teamNameOf?.(channel))}
            color={channelDotColor(channel)}
            selected={selectedId === channel.id}
            leading={
              <MeetChannelKindIcon
                channel={channel}
                className="meet-workspace__sidebar-kind-icon"
              />
            }
            onSelect={() => onSelect(channel.id)}
            trailing={
              <>
                {startLabel ? (
                  <span className="meet-workspace__upcoming-time" title={startLabel}>
                    {startLabel}
                  </span>
                ) : null}
                <MeetSidebarRowMeta
                  live={channelHasLiveCall(channel.id)}
                  audioOnly={channelCallAudioOnly(channel.id)}
                  unreadCount={channel.unreadCount}
                />
              </>
            }
          />
        );
      })}
    </>
  );
}
