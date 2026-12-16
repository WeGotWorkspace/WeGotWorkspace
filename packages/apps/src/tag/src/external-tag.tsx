import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { isOutsideUsername } from "@/lib/people/outside-username";
import { Tag } from "@/tag/src/tag";

const EXTERNAL_TAG_LABEL = "External";

type ExternalTagProps = {
  /** Shows the tag when this is a guest's or another workspace's username. */
  username?: string | null;
  /** Shows the tag regardless of the username (a list that already knows). */
  external?: boolean;
  className?: string;
};

/**
 * A small grey "External" after the name of someone from outside the organization (#2841
 * chunk G), so colleagues see who is not one of them. Someone from outside sees no tags: to
 * them, everyone else is the organization.
 */
export function ExternalTag({ username, external, className }: ExternalTagProps) {
  if (isExternalAccount()) return null;
  if (!(external ?? isOutsideUsername(username))) return null;
  return <Tag label={EXTERNAL_TAG_LABEL} className={className} />;
}
