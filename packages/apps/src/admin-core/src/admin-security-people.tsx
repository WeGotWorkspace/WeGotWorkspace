import { AvatarList, AvatarListRow } from "@/ui/avatar-list";
import { securityLabels as labels } from "@/admin-core/src/admin-security-labels";
import type { AdminSecurityPolicyPerson } from "@/lib/models/admin-security-policy";

/** The people a security policy affects, as the suite's avatar rows (#3049). */
export function AdminSecurityPeople({
  people,
  showSkips = false,
  label,
}: {
  people: AdminSecurityPolicyPerson[];
  showSkips?: boolean;
  label?: string;
}) {
  if (people.length === 0) return null;
  return (
    <AvatarList className="admin-security-pane__people" aria-label={label}>
      {people.map((person) => (
        <AvatarListRow
          key={person.username}
          displayName={person.displayName}
          subtitle={
            showSkips && person.skips > 0
              ? `${person.username} · ${labels.skipped(person.skips)}`
              : person.username
          }
        />
      ))}
    </AvatarList>
  );
}
