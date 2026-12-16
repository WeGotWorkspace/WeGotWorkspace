import {
  WORKSPACE_APP_IDS,
  workspaceAppLabel,
  type WorkspaceAppId,
} from "@/lib/workspace-app-icons";

/** Chrome / account apps — listed below a divider, separate from product apps. */
export const APP_SWITCH_UTILITY_APP_IDS = new Set<WorkspaceAppId>(["admin", "settings"]);

export type AppSwitchMenuApp = {
  id: WorkspaceAppId;
  label: string;
  to: `/${WorkspaceAppId}`;
};

function byDisplayName(a: AppSwitchMenuApp, b: AppSwitchMenuApp): number {
  return a.label.localeCompare(b.label);
}

export const APP_SWITCH_WORKSPACE_APPS: AppSwitchMenuApp[] = WORKSPACE_APP_IDS.map((id) => ({
  id,
  label: workspaceAppLabel(id),
  to: `/${id}` as const,
}));

export const APP_SWITCH_PRODUCT_APPS = APP_SWITCH_WORKSPACE_APPS.filter(
  (app) => !APP_SWITCH_UTILITY_APP_IDS.has(app.id),
).sort(byDisplayName);

const APP_SWITCH_UTILITY_APPS_ALL = APP_SWITCH_WORKSPACE_APPS.filter((app) =>
  APP_SWITCH_UTILITY_APP_IDS.has(app.id),
).sort(byDisplayName);

/**
 * Utility row for the app switch menu. Admin is omitted when the user lacks
 * the same admin-role capability used by the home grid.
 */
export function appSwitchUtilityApps(showAdmin: boolean): AppSwitchMenuApp[] {
  if (showAdmin) return APP_SWITCH_UTILITY_APPS_ALL;
  return APP_SWITCH_UTILITY_APPS_ALL.filter((app) => app.id !== "admin");
}

/** The suite app whose pages `pathname` belongs to (`/notes/all/x` is Notes), if any. */
export function appSwitchAppAtPath(pathname: string): AppSwitchMenuApp | undefined {
  return APP_SWITCH_WORKSPACE_APPS.find(
    (app) => pathname === app.to || pathname.startsWith(`${app.to}/`),
  );
}

/**
 * Full chrome order shared by AppSwitch and the home/dashboard icon grid:
 * product apps A–Z by label, then Admin / Settings (Admin only when allowed).
 */
export function orderedAppSwitchApps(showAdmin: boolean): AppSwitchMenuApp[] {
  return [...APP_SWITCH_PRODUCT_APPS, ...appSwitchUtilityApps(showAdmin)];
}

/** The apps someone from outside (Epic #2840) uses: Drive lists what was shared, Docs and Sheets edit it. */
const EXTERNAL_PRODUCT_APP_IDS: ReadonlySet<WorkspaceAppId> = new Set(["docs", "drive", "sheets"]);

/**
 * A Project collaborator (#2841 chunk G) has every app but Contacts (no address book) and Mail
 * (a guest has no mailbox). Product apps only; Settings is a utility app.
 */
const COLLABORATOR_PRODUCT_APP_IDS: ReadonlySet<WorkspaceAppId> = new Set([
  "calendar",
  "tasks",
  "notes",
  "docs",
  "drive",
  "sheets",
  "meet",
]);

/**
 * The product apps someone may switch to: someone from outside has Docs, Drive and Sheets, and
 * a Project collaborator the Project's apps as well.
 */
export function appSwitchProductApps(external: boolean, collaborator = false): AppSwitchMenuApp[] {
  if (!external) return APP_SWITCH_PRODUCT_APPS;
  const ids = collaborator ? COLLABORATOR_PRODUCT_APP_IDS : EXTERNAL_PRODUCT_APP_IDS;
  return APP_SWITCH_PRODUCT_APPS.filter((app) => ids.has(app.id));
}

/** Someone from outside has no Admin; a Project collaborator keeps a short Settings. */
export function appSwitchUtilityAppsFor(
  external: boolean,
  showAdmin: boolean,
  collaborator = false,
): AppSwitchMenuApp[] {
  if (!external) return appSwitchUtilityApps(showAdmin);
  return collaborator ? appSwitchUtilityApps(false) : [];
}
