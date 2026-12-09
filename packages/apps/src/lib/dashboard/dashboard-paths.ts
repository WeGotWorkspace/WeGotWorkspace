/** The suite home's views and paths, shared with the rail so its Home tile reads active. */
export const DASHBOARD_VIEWS = ["overview", "activity", "today"] as const;
export type DashboardView = (typeof DASHBOARD_VIEWS)[number];

export const DEFAULT_DASHBOARD_VIEW: DashboardView = "overview";

/** True for the home paths, so the rail's Home tile reads active on every view. */
export function isDashboardPathname(pathname: string): boolean {
  return (
    pathname === "/" ||
    DASHBOARD_VIEWS.some((view) => pathname === `/${view}` || pathname === `/${view}/`)
  );
}
