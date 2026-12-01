import { Users2 } from "lucide-react";
import { WorkspaceAppIcon, WorkspaceHomeIcon } from "@/lib/workspace-app-icon";
import type { WorkspaceAppId } from "@/lib/workspace-app-icons";
import type { AppPassword } from "@/lib/api/wgw/app-passwords";
import {
  appPasswordLabels as labels,
  appPasswordScopeLabel,
} from "@/settings-core/src/settings-app-passwords-labels";
import { Tag } from "@/tag/src/tag";
import { UserAvatar, initialsFromDisplayName } from "@/user-avatar/src/user-avatar";

/** The suite icon of the kind of app: Calendar stands for Calendars & tasks, Drive for Files. */
const SCOPE_APP_ICON: Partial<Record<string, WorkspaceAppId>> = {
  carddav: "contacts",
  caldav: "calendar",
  files: "drive",
  meet: "meet",
};

function ScopeIcon({ service }: { service: string }) {
  const appId = SCOPE_APP_ICON[service];
  return appId ? <WorkspaceAppIcon appId={appId} /> : <WorkspaceHomeIcon />;
}

/** A Team's mark: its initials in the neutral tint every Team and person mark shares. */
function TeamMark({ name }: { name: string }) {
  return (
    <UserAvatar
      compact
      size="xs"
      variant="tint"
      displayName={name}
      fallback={initialsFromDisplayName(name)}
    />
  );
}

/**
 * What an app password reaches. The first chip is the kind of app, with its icon. A password
 * for one address book adds a Team chip: the Team's avatar lying beside its name, or, when the
 * book is not reachable any more, a muted chip of the same shape saying so.
 */
export function AppPasswordChips({ row }: { row: AppPassword }) {
  const { service, collection, collectionName } = row.scope;
  const teamName = collectionName ?? collection;
  return (
    <ul className="settings-security-pane__chips" aria-label={labels.scopeLabel}>
      <li>
        <Tag
          size="lg"
          icon={<ScopeIcon service={service} />}
          label={appPasswordScopeLabel(service)}
        />
      </li>
      {collection !== null && teamName !== null ? (
        <li>
          {row.available ? (
            <Tag size="lg" avatar={<TeamMark name={teamName} />} label={teamName} />
          ) : (
            <Tag
              size="lg"
              tone="danger"
              avatar={
                <UserAvatar
                  compact
                  size="xs"
                  variant="tint"
                  displayName={teamName}
                  fallback={<Users2 className="size-3.5" aria-hidden />}
                />
              }
              label={labels.scopeUnavailable}
            />
          )}
        </li>
      ) : null}
    </ul>
  );
}
