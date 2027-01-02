import type { components } from "@wgw/openapi-types/openapi-types";

/**
 * Wire types of `urn:wgw:jmap:teams` (#3227), taken from the OpenAPI contract so the client
 * and the server cannot drift apart.
 */

/** A Team as the caller reads it: name, members by username, and whether they may manage them. */
export type JmapTeam = components["schemas"]["Team"];

/** One member; `email` and `isTeamAdmin` only for who may manage the Team. */
export type JmapTeamRosterMember = components["schemas"]["TeamRosterMember"];

/** A user a team admin may add, from `TeamCandidate/get`. */
export type JmapTeamCandidate = components["schemas"]["TeamCandidate"];

export type JmapTeamGetResponse = {
  accountId: string;
  state: string;
  list: JmapTeam[];
  notFound: string[];
};

/** `Team/set` patch: `members/{username}` (`{}`, `{ isTeamAdmin: true }` or null) and `members/{username}/isTeamAdmin`. */
export type JmapTeamPatch = Record<string, Record<string, boolean> | boolean | null>;

export type JmapTeamCandidatePage = {
  /** Every match, of which `list` is the page asked for. */
  total: number;
  list: JmapTeamCandidate[];
};
