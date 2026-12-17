import { memo } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import {
  WorkspaceAppIcon,
  WorkspaceAppIconOverrideProvider,
  WorkspaceHomeIcon,
} from "@/lib/workspace-app-icon";
import { WORKSPACE_FUTURE_APP_ICON_INLINE } from "@/lib/workspace-app-icon-svgs";
import { workspaceAppLabelFromPath, type WorkspaceAppId } from "@/lib/workspace-app-icons";
import { cn } from "@/lib/utils";
import { useProjectCollaborator } from "@/lib/projects/use-project-collaborator";
import {
  APP_SWITCH_WORKSPACE_APPS,
  appSwitchProductApps,
  appSwitchUtilityAppsFor,
  type AppSwitchMenuApp,
} from "@/app-switch-button/src/app-switch-menu-apps";
import { useShowAdminApp } from "@/app-switch-button/src/use-show-admin-app";
import {
  WE_GOT_WORKSPACE_WORDMARK_LABEL,
  WeGotWorkspaceWordmark,
} from "@/brand-lockup/src/we-got-workspace-wordmark";
import "@/app-switch-button/src/app-switch-button.css";

/** Typographic dropdown mark — same font metrics as the app name (not a Lucide glyph). */
const CHEVRON = "▾";

function futureAppIconMarkup(label: string): string | undefined {
  const id = label.toLowerCase();
  return Object.hasOwn(WORKSPACE_FUTURE_APP_ICON_INLINE, id)
    ? WORKSPACE_FUTURE_APP_ICON_INLINE[id as keyof typeof WORKSPACE_FUTURE_APP_ICON_INLINE]
    : undefined;
}

export type AppSwitchButtonProps = {
  disabled?: boolean;
  /** When set (e.g. `Workspace` on home/install), overrides the subtitle inferred from the route. */
  subtitle?: string;
  onSelect?: (app: AppSwitchMenuApp) => void;
};

/**
 * Memoized so workspace/list polls and sibling inbox updates do not rebuild the
 * switch-trigger SVG (inlined via dangerouslySetInnerHTML) every few seconds.
 */
export const AppSwitchButton = memo(function AppSwitchButton({
  disabled = false,
  subtitle: subtitleProp,
  onSelect: onSelectProp,
}: AppSwitchButtonProps) {
  const path = useRouterState({ select: (r) => r.location.pathname });
  const navigate = useNavigate();
  const showAdmin = useShowAdminApp();
  const { external, collaborator } = useProjectCollaborator();
  const productApps = appSwitchProductApps(external, collaborator);
  const utilityApps = appSwitchUtilityAppsFor(external, showAdmin, collaborator);
  const fromPath = APP_SWITCH_WORKSPACE_APPS.find(
    (a) => path === a.to || path.startsWith(`${a.to}/`),
  );
  const fromSubtitle =
    subtitleProp && subtitleProp !== "Workspace"
      ? APP_SWITCH_WORKSPACE_APPS.find((a) => a.label.toLowerCase() === subtitleProp.toLowerCase())
      : undefined;
  const current = fromSubtitle ?? fromPath ?? APP_SWITCH_WORKSPACE_APPS[0];
  // An app that has artwork but no route yet (Sheets while it is built): its own mark on
  // the trigger, and no suite app is ticked in the menu.
  const previewIconMarkup =
    subtitleProp && !fromSubtitle ? futureAppIconMarkup(subtitleProp) : undefined;
  const subtitle = subtitleProp ?? workspaceAppLabelFromPath(path);
  const isWorkspaceContext = subtitleProp === "Workspace";
  const hasCurrentApp = !isWorkspaceContext && !previewIconMarkup;
  const menuSurfaceKey = isWorkspaceContext ? "workspace" : current.id;
  const onSelect =
    onSelectProp ??
    ((app: AppSwitchMenuApp) => {
      void navigate({ to: app.to });
    });

  const toMenuItem = (app: AppSwitchMenuApp): DropdownMenuEntry => ({
    id: app.id,
    label: app.label,
    icon: (
      <WorkspaceAppIcon
        appId={app.id as WorkspaceAppId}
        className="app-switch-button__menu-icon size-4"
      />
    ),
    // Home / Workspace lockup is not a product app — nothing is current, and every
    // product entry must remain navigable (do not treat the fallback `current` as selected).
    checked: hasCurrentApp && app.id === current.id,
    selected: hasCurrentApp && app.id === current.id,
    onClick: () => {
      if (disabled) return;
      if (hasCurrentApp && app.id === current.id) return;
      onSelect?.(app);
    },
  });

  const menuItems: DropdownMenuEntry[] = [
    ...productApps.map(toMenuItem),
    ...(productApps.length > 0 && utilityApps.length > 0
      ? [{ type: "separator" as const, id: "app-switch-utility-sep" }]
      : []),
    ...utilityApps.map(toMenuItem),
  ];

  return (
    <DropdownMenu
      trigger={
        <button
          type="button"
          disabled={disabled}
          // Product subtitle alone collides with in-app CTAs (e.g. Meet header
          // "Meet"); keep the visible label and name the control as the switcher.
          aria-label={isWorkspaceContext ? undefined : `${subtitle}, switch apps`}
          className={cn(
            "app-switch-button__trigger",
            isWorkspaceContext && "app-switch-button__trigger--workspace",
          )}
        >
          {isWorkspaceContext ? (
            <WorkspaceHomeIcon className="app-switch-button__icon" variant="switch-trigger" />
          ) : previewIconMarkup ? (
            <WorkspaceAppIconOverrideProvider svgMarkup={previewIconMarkup}>
              <WorkspaceAppIcon
                appId={current.id as WorkspaceAppId}
                className="app-switch-button__icon"
                variant="switch-trigger"
              />
            </WorkspaceAppIconOverrideProvider>
          ) : (
            <WorkspaceAppIcon
              appId={current.id as WorkspaceAppId}
              className="app-switch-button__icon"
              variant="switch-trigger"
            />
          )}
          {isWorkspaceContext ? (
            <span className="app-switch-button__label app-switch-button__label--wordmark">
              <span className="sr-only">{WE_GOT_WORKSPACE_WORDMARK_LABEL}</span>
              <WeGotWorkspaceWordmark />
              {!disabled ? (
                <span className="app-switch-button__chevron" aria-hidden>
                  {CHEVRON}
                </span>
              ) : null}
            </span>
          ) : (
            <span className="app-switch-button__label">
              <span className="app-switch-button__label-name">
                {subtitle}
                {!disabled ? (
                  <span className="app-switch-button__chevron" aria-hidden>
                    {CHEVRON}
                  </span>
                ) : null}
              </span>
            </span>
          )}
        </button>
      }
      items={menuItems}
      disabled={disabled}
      contentClassName={cn("app-switch-button__menu", `app-switch-button__menu--${menuSurfaceKey}`)}
    />
  );
});
