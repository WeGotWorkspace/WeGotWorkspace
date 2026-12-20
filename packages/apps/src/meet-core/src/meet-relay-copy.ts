export type RelayCopyOutcome = "issued" | "relay_unavailable" | "relay_denied" | "error";

export type RelayCopyAudience = "affected" | "participant";

/** For an admin: the server had no TURN server to hand out, and where to add one. */
export const MEET_NO_TURN_ADMIN_HINT =
  "No TURN server is set up. Add one in Admin → Real-time collaboration.";

/**
 * In-call sentences for the person whose own network blocks direct
 * connections, and for anyone whose link to one person failed (on that
 * person's tile). An admin also reads where to set up a TURN server: the
 * server answers "relay unavailable" only when it has none to hand out.
 */
export function meetRelayCopy(input: {
  audience: RelayCopyAudience;
  outcome: RelayCopyOutcome | null;
  name: string;
  admin?: boolean;
}): string | null {
  if (input.outcome !== "relay_unavailable") return null;
  if (input.audience === "affected") {
    return input.admin
      ? `Your network is blocking direct connections. ${MEET_NO_TURN_ADMIN_HINT}`
      : "Your network is blocking direct connections. Try another network, or ask your administrator.";
  }
  const tile = `Can't connect to ${input.name}`;
  return input.admin ? `${tile}. ${MEET_NO_TURN_ADMIN_HINT}` : tile;
}
