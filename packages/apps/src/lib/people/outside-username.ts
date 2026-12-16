/**
 * Usernames of people from outside the organization: an invited guest (`gst-`, Epic #2840) or
 * someone from another workspace (`fed-`, #2569). The server reserves both prefixes
 * (`ReservedUsername`), so no colleague's name starts with them.
 */
const OUTSIDE_PREFIXES = ["gst-", "fed-"] as const;

export function isOutsideUsername(username: string | null | undefined): boolean {
  const name = username?.trim().toLowerCase() ?? "";
  return OUTSIDE_PREFIXES.some((prefix) => name.startsWith(prefix));
}
