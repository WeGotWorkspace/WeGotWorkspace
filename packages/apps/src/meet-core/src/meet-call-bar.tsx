import { memo } from "react";
import {
  meetCallBarMeta,
  meetCallBarRoster,
  meetCallBarShownCount,
} from "@/meet-core/src/meet-call-bar-roster";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { ListStickyHeader } from "@/list-sticky-header/src/list-sticky-header";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { UserAvatar, avatarColorForUserId } from "@/user-avatar/src/user-avatar";
import { useMeetElapsedLabel } from "@/meet-core/src/use-meet-elapsed-label";
import { cn } from "@/lib/utils";

export type MeetCallBarPeer = {
  id: string;
  name: string;
  stream?: MediaStream | null;
  remoteMedia?: { camera: boolean; mic: boolean } | null;
  disclosedMedia?: { camera: boolean; mic: boolean; screen?: boolean } | null;
};

export type MeetCallBarProps = {
  /** A fixed timer label (stories). Ignored when `startedAt` is given. */
  elapsedLabel?: string;
  /** When the call started: the bar keeps its own timer, so the page does not tick. */
  startedAt?: number | null;
  selfId: string;
  selfName: string;
  selfStream?: MediaStream | null;
  peers: MeetCallBarPeer[];
  participantCount: number;
  /** Include this user in the roster and show elapsed time. Device controls live on the stage. */
  joined?: boolean;
  className?: string;
};

export {
  meetCallBarMeta,
  meetCallBarRoster,
  meetCallBarShownCount,
  meetCallPreviewPeers,
} from "@/meet-core/src/meet-call-bar-roster";

export function MeetCallBar({
  elapsedLabel = "",
  startedAt,
  selfId,
  selfName,
  selfStream = null,
  peers,
  participantCount,
  joined = false,
  className,
}: MeetCallBarProps) {
  const liveElapsed = useMeetElapsedLabel(joined ? (startedAt ?? null) : null);
  const timer = startedAt === undefined ? elapsedLabel : liveElapsed;
  const roster = meetCallBarRoster({
    joined,
    self: { id: selfId, name: selfName, stream: selfStream },
    peers,
  });
  const meta = meetCallBarMeta(
    meetCallBarShownCount({ joined, participantCount, peerCount: peers.length }),
    joined ? timer : undefined,
  );

  return (
    <ListStickyHeader
      variant="selection"
      className={cn("meet-call-bar", className)}
      label={meta ? `${meetLabels.meetingStarted} ${meta}` : meetLabels.meetingStarted}
      emphasis={meetLabels.meetingStarted}
      rest={meta}
      end={roster.length > 0 ? <MeetCallBarAvatars people={roster} /> : null}
    />
  );
}

type RosterPerson = { id: string; name: string };

function samePeople(a: readonly RosterPerson[], b: readonly RosterPerson[]): boolean {
  return (
    a.length === b.length &&
    a.every((person, index) => person.id === b[index]?.id && person.name === b[index]?.name)
  );
}

/**
 * The avatars with their tooltips. The bar re-renders every second for its
 * timer; this row only when the people in it change.
 */
const MeetCallBarAvatars = memo(
  function MeetCallBarAvatars({ people }: { people: readonly RosterPerson[] }) {
    return (
      <ul className="meet-call-bar__avatars">
        {people.map((person) => (
          <li key={person.id}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <UserAvatar
                    displayName={person.name}
                    ariaLabel={person.name}
                    compact
                    size="xs"
                    color={avatarColorForUserId(person.id)}
                  />
                </span>
              </TooltipTrigger>
              <TooltipContent>{person.name}</TooltipContent>
            </Tooltip>
          </li>
        ))}
      </ul>
    );
  },
  (before, after) => samePeople(before.people, after.people),
);
