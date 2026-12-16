export type CalendarParticipationStatus =
  "needs-action" | "accepted" | "tentative" | "declined" | "delegated";

export type CalendarAttendeeRole = "required" | "optional";

export type CalendarAttendee = {
  email: string;
  name: string;
  participationStatus: CalendarParticipationStatus;
  /** Required → JMAP `attendee` / ICS REQ-PARTICIPANT. Optional → `optional` / OPT-PARTICIPANT. */
  role?: CalendarAttendeeRole;
  isOrganizer?: boolean;
};

export type CalendarInvitee = {
  username: string;
  email: string;
  name: string;
  /**
   * True when this person shares a Team with the viewer. An admin's directory
   * also lists people outside their Teams (`false`): invitable, but never
   * offered for DMs or shares. Absent (mock or older cache) counts as true.
   */
  sharesTeam?: boolean;
  /** An external person (guest or federated) the viewer's Project adds: tagged in the picker (#2841). */
  projectCollaborator?: boolean;
};

export type JmapParticipant = {
  "@type"?: "Participant";
  email?: string;
  name?: string;
  roles?: Record<string, boolean> | string[];
  participationStatus?: string;
  expectReply?: boolean;
  sendTo?: { imip?: string };
};

function participantRoleIds(roles: JmapParticipant["roles"]): string[] {
  if (!roles) return [];
  if (Array.isArray(roles)) {
    return roles.filter((role): role is string => typeof role === "string" && role !== "");
  }
  return Object.entries(roles)
    .filter(([, enabled]) => enabled === true)
    .map(([role]) => role);
}

export function attendeeRoleFromRoles(roles: JmapParticipant["roles"]): CalendarAttendeeRole {
  return participantRoleIds(roles).includes("optional") ? "optional" : "required";
}

export function jmapRolesForAttendee(
  role: CalendarAttendeeRole | undefined,
): Record<string, boolean> {
  return role === "optional" ? { optional: true } : { attendee: true };
}

export function inviteeAddress(invitee: CalendarInvitee): string {
  return invitee.email || invitee.username;
}

export function normalizeParticipantAddress(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith("mailto:") ? trimmed.slice(7) : trimmed;
}

function inviteeAliases(invitee: CalendarInvitee): string[] {
  return [invitee.email, invitee.username]
    .map((value) => normalizeParticipantAddress(value))
    .filter(Boolean);
}

export function attendeeIdentityKeys(
  attendee: Pick<CalendarAttendee, "email">,
  invitees: CalendarInvitee[] = [],
): string[] {
  const email = normalizeParticipantAddress(attendee.email);
  const keys = new Set<string>();
  if (email) keys.add(email);
  for (const invitee of invitees) {
    const aliases = inviteeAliases(invitee);
    if (aliases.includes(email)) {
      for (const alias of aliases) keys.add(alias);
    }
  }
  return [...keys];
}

/** The teammate behind an attendee address (email or username), if they are one. */
export function inviteeForAttendee(
  attendee: Pick<CalendarAttendee, "email">,
  invitees: CalendarInvitee[] = [],
): CalendarInvitee | undefined {
  const email = normalizeParticipantAddress(attendee.email);
  if (!email) return undefined;
  return invitees.find((invitee) => inviteeAliases(invitee).includes(email));
}

export function attendeesReferToSamePerson(
  left: Pick<CalendarAttendee, "email">,
  right: Pick<CalendarAttendee, "email">,
  invitees: CalendarInvitee[] = [],
): boolean {
  const rightKeys = new Set(attendeeIdentityKeys(right, invitees));
  return attendeeIdentityKeys(left, invitees).some((key) => rightKeys.has(key));
}

export function attendeesIncludeInvitee(
  attendees: CalendarAttendee[],
  invitee: CalendarInvitee,
): boolean {
  return attendees.some((row) =>
    attendeesReferToSamePerson(row, { email: inviteeAddress(invitee) }, [invitee]),
  );
}

export function isSessionInvitee(invitee: CalendarInvitee, sessionEmail?: string): boolean {
  const self = sessionEmail?.trim();
  if (!self) return false;
  return attendeesReferToSamePerson({ email: self }, { email: inviteeAddress(invitee) }, [invitee]);
}

/**
 * Username vs email (e.g. `admin` vs `admin@localhost`) — same rule as the
 * invitee inbox (`isInviteeNotification` session-address aliases).
 */
export function calendarSessionOwnsAddress(
  address: string,
  sessionAddresses: readonly string[],
): boolean {
  const target = normalizeParticipantAddress(address);
  if (!target || sessionAddresses.length === 0) return false;
  const aliases = sessionAddresses
    .map((value) => normalizeParticipantAddress(value))
    .filter(Boolean);
  if (aliases.includes(target)) return true;
  const targetLocal = target.split("@")[0] ?? "";
  return aliases.some((alias) => {
    const local = alias.split("@")[0] ?? "";
    return local !== "" && (local === target || local === targetLocal);
  });
}

function sessionAddressesForMatch(
  sessionEmail: string | undefined,
  invitees: CalendarInvitee[],
): string[] {
  const raw = sessionEmail?.trim();
  if (!raw) return [];
  const addresses = new Set<string>([raw]);
  for (const invitee of invitees) {
    if (
      isSessionInvitee(invitee, raw) ||
      calendarSessionOwnsAddress(invitee.email, [raw]) ||
      calendarSessionOwnsAddress(invitee.username, [raw])
    ) {
      if (invitee.email.trim()) addresses.add(invitee.email);
      if (invitee.username.trim()) addresses.add(invitee.username);
    }
  }
  return [...addresses];
}

/** True when the session user is the ORGANIZER/owner (`roles.owner` / `isOrganizer`). */
export function isSessionEventOrganizer(
  attendees: CalendarAttendee[],
  sessionEmail?: string,
  invitees: CalendarInvitee[] = [],
): boolean {
  const addresses = sessionAddressesForMatch(sessionEmail, invitees);
  const organizer = attendees.find((row) => row.isOrganizer);
  if (organizer) {
    return calendarSessionOwnsAddress(organizer.email, addresses);
  }
  if (addresses.length === 0) return true;
  return !attendees.some(
    (row) => !row.isOrganizer && calendarSessionOwnsAddress(row.email, addresses),
  );
}

/** True when the session user is a non-organizer attendee (may change their RSVP). */
export function isSessionEventInvitee(
  attendees: CalendarAttendee[],
  sessionEmail?: string,
  invitees: CalendarInvitee[] = [],
): boolean {
  return sessionEventInvitee(attendees, sessionEmail, invitees) !== null;
}

/** Current user's PARTSTAT when they are a non-organizer attendee. */
export function sessionEventInviteeStatus(
  attendees: CalendarAttendee[],
  sessionEmail?: string,
  invitees: CalendarInvitee[] = [],
): CalendarParticipationStatus | null {
  return sessionEventInvitee(attendees, sessionEmail, invitees)?.participationStatus ?? null;
}

function sessionEventInvitee(
  attendees: CalendarAttendee[],
  sessionEmail?: string,
  invitees: CalendarInvitee[] = [],
): CalendarAttendee | null {
  if (isSessionEventOrganizer(attendees, sessionEmail, invitees)) return null;
  const addresses = sessionAddressesForMatch(sessionEmail, invitees);
  return (
    attendees.find((row) => !row.isOrganizer && calendarSessionOwnsAddress(row.email, addresses)) ??
    null
  );
}

/** Attendees shown in the Invitees card: not the organizer, one row per person. */
export function listedInviteeAttendees(
  attendees: CalendarAttendee[],
  invitees: CalendarInvitee[] = [],
): CalendarAttendee[] {
  const organizer = attendees.find((row) => row.isOrganizer);
  const listed: CalendarAttendee[] = [];
  for (const row of attendees) {
    if (row.isOrganizer) continue;
    if (organizer && attendeesReferToSamePerson(row, organizer, invitees)) continue;
    if (listed.some((existing) => attendeesReferToSamePerson(existing, row, invitees))) continue;
    listed.push(row);
  }
  return listed;
}

/**
 * Organizer row for the Invitees card. Prefers the marked owner; on create
 * (no owner row yet) injects the session user when they are the organizer.
 */
export function organizerAttendeeForList(
  attendees: CalendarAttendee[],
  invitees: CalendarInvitee[] = [],
  sessionEmail?: string,
): CalendarAttendee | null {
  const existing = attendees.find((row) => row.isOrganizer);
  if (existing) return existing;
  if (!isSessionEventOrganizer(attendees, sessionEmail, invitees)) return null;
  const email = sessionEmail?.trim();
  if (!email) return null;
  const invitee = invitees.find((row) => isSessionInvitee(row, email));
  return {
    email: invitee ? inviteeAddress(invitee) : email,
    name: invitee?.name.trim() || email,
    participationStatus: "accepted",
    isOrganizer: true,
    role: "required",
  };
}

function mergeAttendeeDuplicate(
  current: CalendarAttendee,
  incoming: CalendarAttendee,
): CalendarAttendee {
  const preferIncomingEmail = isLikelyEmail(incoming.email) && !isLikelyEmail(current.email);
  return {
    email: preferIncomingEmail ? incoming.email : current.email,
    name:
      current.name && current.name !== current.email ? current.name : incoming.name || current.name,
    participationStatus:
      current.participationStatus === "needs-action"
        ? incoming.participationStatus
        : current.participationStatus,
    role: incoming.role === "optional" || current.role === "optional" ? "optional" : "required",
    isOrganizer: Boolean(current.isOrganizer || incoming.isOrganizer),
  };
}

function emailFromParticipant(participant: JmapParticipant): string {
  return normalizeParticipantAddress(participant.email ?? participant.sendTo?.imip ?? "");
}

export function attendeesFromParticipants(
  participants: Record<string, JmapParticipant> | undefined,
): CalendarAttendee[] {
  if (!participants) return [];
  const attendees: CalendarAttendee[] = [];
  for (const participant of Object.values(participants)) {
    const email = emailFromParticipant(participant);
    if (!email) continue;
    const roles = participant.roles;
    const next: CalendarAttendee = {
      email,
      name: participant.name?.trim() || email,
      participationStatus: normalizeParticipationStatus(participant.participationStatus),
      role: attendeeRoleFromRoles(roles),
      isOrganizer: participantRoleIds(roles).includes("owner"),
    };
    const existingIndex = attendees.findIndex((row) => attendeesReferToSamePerson(row, next));
    if (existingIndex >= 0) {
      attendees[existingIndex] = mergeAttendeeDuplicate(attendees[existingIndex]!, next);
      continue;
    }
    attendees.push(next);
  }
  return attendees;
}

export function participantsFromAttendees(
  attendees: CalendarAttendee[],
  organizer?: { email: string; name?: string },
): Record<string, JmapParticipant> | undefined {
  const map: Record<string, JmapParticipant> = {};
  const organizerEmail = organizer?.email.trim().toLowerCase() ?? "";
  if (organizerEmail) {
    map.org = {
      "@type": "Participant",
      email: organizerEmail,
      name: organizer?.name?.trim() || organizerEmail,
      roles: { owner: true },
      participationStatus: "accepted",
    };
  }
  let index = 0;
  const seen = new Set<string>(organizerEmail ? [organizerEmail] : []);
  for (const attendee of attendees) {
    if (attendee.isOrganizer) continue;
    const email = normalizeParticipantAddress(attendee.email);
    if (!email || seen.has(email) || email === organizerEmail) continue;
    seen.add(email);
    map[`att${++index}`] = {
      "@type": "Participant",
      email,
      name: attendee.name.trim() || email,
      roles: jmapRolesForAttendee(attendee.role),
      expectReply: true,
      participationStatus: attendee.participationStatus,
    };
  }
  return Object.keys(map).length ? map : undefined;
}

export function isLikelyEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+$/.test(value.trim());
}

export function organizerAddress(session: {
  email?: string;
  username?: string;
  displayName?: string;
}): { email: string; name?: string } | undefined {
  const email = session.email?.trim() || session.username?.trim() || "";
  if (!email) return undefined;
  return { email, name: session.displayName?.trim() || email };
}

export function attendeesEqual(a: CalendarAttendee[], b: CalendarAttendee[]): boolean {
  if (a.length !== b.length) return false;
  const key = (attendee: CalendarAttendee) =>
    `${attendee.email.toLowerCase()}:${attendee.participationStatus}:${attendee.role ?? "required"}:${attendee.isOrganizer ? "1" : "0"}`;
  const left = [...a].map(key).sort();
  const right = [...b].map(key).sort();
  return left.every((value, index) => value === right[index]);
}

/**
 * Current user's RSVP on a wire event. Organizer-owned events (or no self attendee)
 * return null so the grid keeps the solid calendar color.
 */
export function ownEventRsvpPresentation(
  participants: Record<string, JmapParticipant> | undefined,
  sessionEmail?: string,
): CalendarParticipationStatus | null {
  const selfEmail = sessionEmail?.trim();
  if (!selfEmail) return null;
  const self = attendeesFromParticipants(participants).find((row) =>
    attendeesReferToSamePerson(row, { email: selfEmail }),
  );
  if (!self || self.isOrganizer) return null;
  return self.participationStatus;
}

export function eventCardRsvpAttr(
  status: CalendarParticipationStatus | null | undefined,
): "needs-action" | "tentative" | "" {
  if (status === "needs-action" || status === "tentative") return status;
  return "";
}

export function normalizeParticipationStatus(
  value: string | undefined,
): CalendarParticipationStatus {
  switch ((value ?? "").trim().toLowerCase().replace("_", "-")) {
    case "accepted":
      return "accepted";
    case "tentative":
      return "tentative";
    case "declined":
      return "declined";
    case "delegated":
      return "delegated";
    default:
      return "needs-action";
  }
}
