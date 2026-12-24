import { useId } from "react";
import { WorkspaceAppIcon, WorkspaceHomeIcon } from "@/lib/workspace-app-icon";
import { workspaceAppLabel } from "@/lib/workspace-app-icons";
import type { ProjectTeam } from "@/lib/api/wgw/projects";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import {
  APP_PASSWORD_APPS,
  appPasswordLabels as labels,
  type AppPasswordApp,
} from "@/settings-core/src/settings-app-passwords-labels";
import { controlSizeClassName } from "@/ui/control-size";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/** What the trigger shows: the suite mark for All Apps, else the chosen apps' icons (and names for one or two). */
function ScopeSummary({ apps }: { apps: readonly AppPasswordApp[] | null }) {
  const ordered = apps === null ? [] : APP_PASSWORD_APPS.filter((app) => apps.includes(app));
  // The select trigger clamps its direct child span (line-clamp); the row of icon and text is
  // the child of that span, so it stays one line.
  return (
    <span>
      <span className="settings-app-passwords__scope-summary">
        {apps === null ? (
          <>
            <WorkspaceHomeIcon />
            {labels.scopeAllApps}
          </>
        ) : (
          <>
            {ordered.map((app) => (
              <WorkspaceAppIcon key={app} appId={app} />
            ))}
            {ordered.length <= 2 ? ordered.map(workspaceAppLabel).join(", ") : null}
          </>
        )}
      </span>
    </span>
  );
}

type ScopeFieldProps = {
  /** Null: every app. */
  value: readonly AppPasswordApp[] | null;
  onChange: (apps: AppPasswordApp[] | null) => void;
  disabled?: boolean;
  error?: string;
};

/**
 * Which apps may use the password: a field that opens the suite's menu with check marks. All
 * Apps is the first row (the default, no list); the six apps are rows below it. Ticking an app
 * leaves All Apps, choosing All Apps clears the ticks, and unticking the last app goes back to All Apps.
 */
export function ScopeField({ value, onChange, disabled = false, error }: ScopeFieldProps) {
  const id = useId();
  const toggle = (app: AppPasswordApp) => {
    if (value === null) return onChange([app]);
    const next = value.includes(app) ? value.filter((chosen) => chosen !== app) : [...value, app];
    // Unticking the last app goes back to All Apps.
    onChange(
      next.length > 0 ? APP_PASSWORD_APPS.filter((candidate) => next.includes(candidate)) : null,
    );
  };
  const items: DropdownMenuEntry[] = [
    {
      id: "all",
      label: labels.scopeAllApps,
      icon: <WorkspaceHomeIcon className="settings-app-passwords__menu-icon" />,
      checked: value === null,
      keepOpen: true,
      onClick: () => onChange(null),
    },
    { type: "separator", id: "apps-separator" },
    ...APP_PASSWORD_APPS.map((app) => {
      const checked = value?.includes(app) ?? false;
      return {
        id: app,
        label: workspaceAppLabel(app),
        icon: <WorkspaceAppIcon appId={app} className="settings-app-passwords__menu-icon" />,
        checked,
        keepOpen: true,
        onClick: () => toggle(app),
      };
    }),
  ];
  return (
    <FieldLabelRow
      layout="inline"
      fill
      label={labels.scopeLabel}
      description={labels.scopeDescription}
      htmlFor={id}
    >
      <div className="flex w-full min-w-0 flex-col gap-1.5">
        <DropdownMenu
          items={items}
          disabled={disabled}
          trigger={
            <button
              id={id}
              type="button"
              aria-invalid={error ? true : undefined}
              className={cn("select-trigger", controlSizeClassName("select-trigger", "md"))}
            >
              <ScopeSummary apps={value} />
              <ChevronDown className="select-trigger__icon" aria-hidden />
            </button>
          }
        />
        {error ? (
          <p role="alert" className="m-0 text-[0.8rem] font-medium text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </FieldLabelRow>
  );
}

type AccessFieldProps = {
  value: string;
  onChange: (value: string) => void;
  teams: readonly ProjectTeam[];
  /** A quiet line under the field (why a pick matters). */
  hint?: string;
};

/** Whose things the password reaches, for any apps: All, Personal or one Team's. */
export function AccessField({ value, onChange, teams, hint }: AccessFieldProps) {
  const id = useId();
  return (
    <FieldLabelRow
      layout="inline"
      fill
      label={labels.accessLabel}
      description={labels.accessDescription}
      htmlFor={id}
      below={hint ? <p className="settings-app-passwords__hint">{hint}</p> : undefined}
    >
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{labels.accessAll}</SelectItem>
          <SelectItem value="personal">{labels.accessPersonal}</SelectItem>
          {/* Team address book ids are `group-{slug}`, as the web app and the API name them. */}
          {teams.map((team) => (
            <SelectItem key={team.slug} value={`group-${team.slug}`}>
              {team.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldLabelRow>
  );
}
