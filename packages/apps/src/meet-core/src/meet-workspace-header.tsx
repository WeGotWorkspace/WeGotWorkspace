import { useProjects } from "@/lib/projects/projects-store";
import { TeamMembersStack } from "@/share-ui/team-members-stack";
import { Mic, Pencil, Video } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { cn } from "@/lib/utils";
import { meetCallLiveIcon } from "@/meet-core/src/meet-call-live-icon";
import { SidebarSegmentedNewMenu } from "@/sidebar-segmented-new-menu/src/sidebar-segmented-new-menu";
import { ViewHeader } from "@/view-header/src/view-header";
import { PersonAvatar } from "@/user-avatar/src/person-avatar";
import type { ChatAuthorPresence } from "@/lib/models/chat-types";
import { MeetChannelKindIcon } from "@/projects-ui/src/meet-channel-kind-icon";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { meetChannelLockedByProject } from "@/meet-core/src/meet-channel-partition";
import type { MeetChannel } from "@/lib/models/meet-types";

export type MeetWorkspaceHeaderProps = {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  title: string;
  /** Selected channel, or null for a DM or an ad-hoc visit. */
  selected: MeetChannel | null;
  /** A DM is open: the person's avatar with the online dot is the header mark, as on its sidebar row. */
  directMessage?: {
    displayName: string;
    username: string;
    presence: ChatAuthorPresence;
  } | null;
  /** A conversation is open, so the action cluster belongs on screen. */
  conversationOpen: boolean;
  /** Start is offered only while no meeting is live here. */
  showStart: boolean;
  onStartCall: (options?: { video?: boolean }) => void;
  /**
   * A meeting is live here and this user is not in it: Join takes Meet's place,
   * with the same audio-only option. `audioOnly` marks an audio-only meeting.
   */
  join?: { audioOnly: boolean; onJoin: (options?: { video?: boolean }) => void } | null;
  onEditChannel: (channel: MeetChannel) => void;
  /** The signed-in user, left out of the Team's avatar stack. */
  selfUsername?: string;
};

function HeaderKindIcon({ channel }: { channel: MeetChannel }) {
  return <MeetChannelKindIcon channel={channel} className="meet-workspace__header-kind-icon" />;
}

/** Main header: conversation title with its edit button, plus Meet (or Join while live). */
export function MeetWorkspaceHeader({
  sidebarOpen,
  onToggleSidebar,
  title,
  selected,
  directMessage = null,
  conversationOpen,
  showStart,
  onStartCall,
  join = null,
  onEditChannel,
  selfUsername,
}: MeetWorkspaceHeaderProps) {
  // A Team or Project chat shows who has access through its Team; DMs and own channels do not.
  const { projects } = useProjects();
  const projectTeamSlug = selected?.projectId
    ? (projects.find((project) => project.id === selected.projectId)?.teamSlug ?? null)
    : null;
  const teamSlug =
    projectTeamSlug ?? (selected?.scope === "group" ? (selected.groupSlug ?? null) : null);
  const MainIcon = join ? meetCallLiveIcon(join.audioOnly) : Video;
  return (
    <ViewHeader
      sidebarOpen={sidebarOpen}
      onToggleSidebar={onToggleSidebar}
      // A channel's # is its icon, as in the sidebar row; the heading is the name.
      title={selected && selected.kind !== "meeting" ? selected.name.toLowerCase() : title}
      titlePrefix={
        selected ? (
          <HeaderKindIcon channel={selected} />
        ) : directMessage ? (
          // As a Team avatar in a channel header: same size, same "Name (status)" tooltip.
          <PersonAvatar {...directMessage} tooltip />
        ) : null
      }
      // Edit sits on the name it changes, as rename in Docs.
      titleSuffix={
        <>
          {/* A Project channel's name follows the Project: no pencil. */}
          {conversationOpen && selected && !meetChannelLockedByProject(selected) ? (
            <IconButton
              className="meet-workspace__header-edit"
              icon={<Pencil />}
              label={selected.kind === "meeting" ? meetLabels.editMeeting : meetLabels.editChannel}
              size="sm"
              variant="outline"
              onClick={() => onEditChannel(selected)}
            />
          ) : null}
          <TeamMembersStack teamSlug={teamSlug} selfUsername={selfUsername} />
        </>
      }
      actions={
        conversationOpen && (showStart || join) ? (
          <div className="meet-workspace__header-actions">
            {/* Join takes Meet's place while a meeting is live: the same split button. */}
            <SidebarSegmentedNewMenu
              className={cn("meet-workspace__header-start", join && "meet-workspace__header-join")}
              mainLabel={join ? meetLabels.join : meetLabels.meet}
              menuLabel={meetLabels.startCallMenu}
              icon={<MainIcon />}
              size="md"
              stretch={false}
              onMainAction={() => (join ? join.onJoin() : onStartCall())}
              items={[
                {
                  id: "audio-only",
                  label: join ? meetLabels.joinAudioOnly : meetLabels.startAudioOnly,
                  icon: <Mic aria-hidden />,
                  onClick: () =>
                    join ? join.onJoin({ video: false }) : onStartCall({ video: false }),
                },
              ]}
            />
          </div>
        ) : null
      }
    />
  );
}
