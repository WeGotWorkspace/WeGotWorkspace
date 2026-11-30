import { Pin } from "lucide-react";
import { AvatarList, AvatarListAction, AvatarListRow } from "@/ui/avatar-list";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { UserAvatar, avatarColorForUserId } from "@/user-avatar/src/user-avatar";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { cn } from "@/lib/utils";
import "@/meet-core/src/meet-call-audio-only.css";

export type MeetAudioOnlyPerson = {
  id: string;
  name: string;
  speaking: boolean;
  micOn: boolean;
};

/** Avatars drawn on the chip itself; the rest are counted. */
const STACKED_AVATARS = 3;

/**
 * People beyond the visible-tile limit (#2465): one tile-sized chip with
 * their avatars and "+N audio only". Their sound keeps playing elsewhere.
 * Opening it lists them; pinning one gives them a video tile.
 */
export function MeetCallAudioOnly({
  people,
  onPin,
}: {
  people: readonly MeetAudioOnlyPerson[];
  onPin: (id: string) => void;
}) {
  if (people.length === 0) return null;
  // A speaker waiting for a slot comes first, so the chip shows who talks.
  const ordered = [...people].sort((a, b) => Number(b.speaking) - Number(a.speaking));
  const speaking = ordered.some((person) => person.speaking);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn("meet-audio-only", speaking && "meet-audio-only--speaking")}
        >
          <span className="meet-audio-only__avatars" aria-hidden>
            {ordered.slice(0, STACKED_AVATARS).map((person) => (
              <UserAvatar
                key={person.id}
                displayName={person.name}
                compact
                size="md"
                color={avatarColorForUserId(person.id)}
                className="meet-audio-only__avatar"
              />
            ))}
          </span>
          <span className="meet-audio-only__label">{meetLabels.audioOnlyCount(people.length)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="meet-popover-surface meet-audio-only__list w-72 p-3"
        aria-label={meetLabels.audioOnlyListTitle}
        onOpenAutoFocus={(event) => {
          // Focus the list itself: on the first pin button, its tooltip would cover the hint.
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <p className="meet-audio-only__hint">{meetLabels.audioOnlyHint}</p>
        <AvatarList>
          {ordered.map((person) => (
            <AvatarListRow
              key={person.id}
              displayName={person.name}
              subtitle={
                person.speaking
                  ? meetLabels.speaking
                  : person.micOn
                    ? meetLabels.audioOnlyListening
                    : meetLabels.audioOnlyMuted
              }
            >
              <AvatarListAction
                label={meetLabels.pinParticipant(person.name)}
                icon={<Pin />}
                onClick={() => onPin(person.id)}
              />
            </AvatarListRow>
          ))}
        </AvatarList>
      </PopoverContent>
    </Popover>
  );
}
