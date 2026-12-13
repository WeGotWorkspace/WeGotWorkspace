import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { CalendarInvitee } from "@/lib/models/calendar-attendees";
import type { ProjectPerson } from "@wgw/openapi-types/projects-types";

export type { ProjectPerson };

/**
 * `GET /projects/{id}/people` (#2841): the people inside one Project, the Team's members plus
 * the Project's collaborators from outside. Pickers inside the Project's items offer them, to a
 * member and to a collaborator alike.
 */
export async function fetchProjectPeople(projectId: string): Promise<ProjectPerson[]> {
  const res = await wgwFetch(`/projects/${encodeURIComponent(projectId)}/people`);
  if (!res.ok)
    throw new WgwRequestError(`Could not load the Project's people (${res.status})`, res.status);
  const body = (await wgwReadJson(res)) as { list?: unknown };
  return Array.isArray(body.list) ? (body.list as ProjectPerson[]) : [];
}

/** Someone from outside the organization: an invited guest or a federated user. */
export function isExternalPerson(person: Pick<ProjectPerson, "origin">): boolean {
  return person.origin === "guest" || person.origin === "federated";
}

/**
 * The invitee directory for an event in a Project calendar: the account's directory plus the
 * Project's people who have a calendar address and are not listed yet. A person added here
 * shares no Team with the viewer (`sharesTeam: false`): invitable, never offered for DMs or
 * shares. An external one is tagged `projectCollaborator`, also when the directory lists them. A guest has no address and cannot be an attendee, so they are left out.
 */
export function inviteesWithProjectPeople(
  invitees: readonly CalendarInvitee[],
  people: readonly ProjectPerson[],
): CalendarInvitee[] {
  const usernames = new Set(invitees.map((invitee) => invitee.username.toLowerCase()));
  const emails = new Set(invitees.map((invitee) => invitee.email.toLowerCase()));
  const external = new Set(
    people.filter(isExternalPerson).map((person) => person.username.toLowerCase()),
  );
  const added: CalendarInvitee[] = [];
  for (const person of people) {
    const email = person.email?.trim() ?? "";
    const username = person.username.toLowerCase();
    if (email === "" || usernames.has(username) || emails.has(email.toLowerCase())) continue;
    const collaborator = external.has(username);
    usernames.add(username);
    emails.add(email.toLowerCase());
    added.push({
      username: person.username,
      email,
      name: person.displayName,
      sharesTeam: false,
      ...(collaborator ? { projectCollaborator: true } : {}),
    });
  }
  const listed = invitees.map((invitee) =>
    external.has(invitee.username.toLowerCase())
      ? { ...invitee, projectCollaborator: true }
      : invitee,
  );
  return [...listed, ...added];
}

/**
 * Who the @ menu of a channel offers. Inside a Project's channel (#2841) it is the Project's
 * people, Team members and collaborators alike, guests included (a mention needs no calendar
 * address); a collaborator has no directory, so this is their only list. A channel outside a
 * Project keeps the scheduling directory, which never lists a collaborator.
 */
export function mentionPrincipalsFor(
  directory: readonly { id: string; displayName: string }[],
  projectId: string | null | undefined,
  people: readonly ProjectPerson[],
): { id: string; displayName: string }[] {
  const source = projectId
    ? people.map((person) => ({ id: person.username, displayName: person.displayName }))
    : directory;
  return source.map((principal) => ({ id: principal.id, displayName: principal.displayName }));
}
