import type {
  DriveShare,
  DriveShareAtPath,
  DriveShareEffectiveGrant,
  DriveSharePublicSummary,
} from "@wgw/openapi-types/drive-types";

export function findShareRecord(atPath: DriveShareAtPath, shareId: string): DriveShare | undefined {
  for (const list of [atPath.directShares, atPath.coveringShares, atPath.nestedShares]) {
    const hit = list.find((entry) => entry.share.id === shareId);
    if (hit) return hit.share;
  }
  return undefined;
}

export function findDirectMemberShare(atPath: DriveShareAtPath): DriveShare | undefined {
  return atPath.directShares.find(
    (entry) => entry.relationship === "direct" && entry.share.kind === "member",
  )?.share;
}

export function findDirectPublicShare(
  atPath: DriveShareAtPath,
): DriveSharePublicSummary | undefined {
  return atPath.publicShares.find((entry) => !entry.inherited && entry.sharePath === atPath.path);
}

export function buildPublicShareUrl(token: string): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}/share/${token}`;
  }
  return `/share/${token}`;
}

export async function copyShareText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * A grant to someone from outside (#2840): a pending email invitation, or the
 * guest account that accepted one (the API sets `invitedEmail` only for those).
 */
export function isExternalGrant(grant: DriveShareEffectiveGrant): boolean {
  return grant.principalType === "email" || Boolean(grant.invitedEmail);
}

/** Usernames of accepted guests on this path; the Team list leaves them out. */
export function externalUsernames(atPath: DriveShareAtPath): Set<string> {
  return new Set(
    atPath.effectiveGrants
      .filter((grant) => grant.principalType === "user" && Boolean(grant.invitedEmail))
      .map((grant) => grant.principal),
  );
}

/** A plausible email address for an invitation; the server has the final say. */
export function isValidGuestEmail(value: string): boolean {
  const email = value.trim();
  if (email.includes(" ") || !email.includes("@")) return false;
  const [local, domain] = email.split("@");
  return Boolean(local) && Boolean(domain?.includes(".")) && !domain!.endsWith(".");
}
