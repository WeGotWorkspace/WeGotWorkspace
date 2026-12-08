/**
 * Path routing for the suite home, in the shape of the other apps (`/tasks/state/today`):
 * one path per view, and the activity filter as a search param.
 *
 *   /overview   /today   /activity   (?filter=mentions|invites|shared|assigned)
 *
 * `/` redirects to the default view; the Project scope stays in its shared stored setting,
 * as in every other app.
 */
import { ACTIVITY_FILTERS, type ActivityFilter } from "@/dashboard-core/src/dashboard-activity";

export const DASHBOARD_VIEWS = ["overview", "activity", "today"] as const;
export type DashboardView = (typeof DASHBOARD_VIEWS)[number];

export const DEFAULT_DASHBOARD_VIEW: DashboardView = "overview";

export type DashboardRouteSearch = { filter?: ActivityFilter };

/** The view a path shows; `/` and anything unknown is the default view. */
export function dashboardViewFromPathname(pathname: string): DashboardView {
  const segment = pathname.split("/").filter(Boolean)[0];
  return (DASHBOARD_VIEWS as readonly string[]).includes(segment ?? "")
    ? (segment as DashboardView)
    : DEFAULT_DASHBOARD_VIEW;
}

/** True for the home paths, so the rail's Home tile reads active on every view. */
export function isDashboardPathname(pathname: string): boolean {
  return (
    pathname === "/" ||
    DASHBOARD_VIEWS.some((view) => pathname === `/${view}` || pathname === `/${view}/`)
  );
}

export function validateDashboardRouteSearch(
  search: Record<string, unknown>,
): DashboardRouteSearch {
  const filter = search.filter;
  return typeof filter === "string" && (ACTIVITY_FILTERS as readonly string[]).includes(filter)
    ? { filter: filter as ActivityFilter }
    : {};
}
