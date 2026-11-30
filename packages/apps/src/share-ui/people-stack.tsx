import type { UserAvatarPresence } from "@/lib/models/user-presence";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { PersonAvatar } from "@/user-avatar/src/person-avatar";
import { userPresenceLabel } from "@/user-avatar/src/user-presence-label";
import "@/share-ui/people-stack.css";

const VISIBLE = 3;

export type PeopleStackPerson = {
  username: string;
  displayName: string;
  /** The status dot and the "(status)" in the tooltip; left out while unknown. */
  presence?: UserAvatarPresence;
};

export type PeopleStackProps = {
  /** In the order to show, most relevant first. */
  people: readonly PeopleStackPerson[];
  /** Names the group and heads the +N list ("People with access", "In this note"). */
  heading: string;
  /** The +N button's accessible name. */
  moreLabel: (count: number) => string;
  className?: string;
};

/**
 * Up to three people as overlapping avatars with "Name (status)" tooltips, then +N opening a
 * read-only list of everyone. The one look for "who is here" in headers: a Team's members,
 * the people in a document.
 */
export function PeopleStack({ people, heading, moreLabel, className }: PeopleStackProps) {
  if (people.length === 0) return null;
  const visible = people.slice(0, VISIBLE);
  const rest = people.length - visible.length;
  return (
    <div
      className={className ? `people-stack ${className}` : "people-stack"}
      aria-label={heading}
      role="group"
    >
      {visible.map((person) => (
        <PersonAvatar
          key={person.username}
          displayName={person.displayName}
          username={person.username}
          presence={person.presence}
          tooltip
          tooltipTriggerClassName="people-stack__avatar"
        />
      ))}
      {rest > 0 ? (
        // A read-only list: the people are information here, not actions.
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="people-stack__more" aria-label={moreLabel(rest)}>
              +{rest}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={10}
            collisionPadding={16}
            frost
            aria-label={heading}
            className="people-stack__list w-64 p-1.5"
          >
            <p className="people-stack__list-heading">{heading}</p>
            <ul>
              {people.map((person) => {
                const status = userPresenceLabel(person.presence);
                return (
                  <li key={person.username} className="people-stack__list-row">
                    <PersonAvatar
                      displayName={person.displayName}
                      username={person.username}
                      presence={person.presence}
                    />
                    <span className="people-stack__list-name">{person.displayName}</span>
                    {status ? <span className="people-stack__list-status">{status}</span> : null}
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
