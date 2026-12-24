import {
  SIDE_PANEL_DOCK_MIN,
  resolveSidePanelLayout,
  sidePanelLayoutMediaQueries,
  useSidePanelLayout,
  type SidePanelLayout,
} from "@/sidebar-panel/src/use-side-panel-layout";

/** Viewports below this width use the review SideDrawer overlay; at/above use a pinned right panel. */
export const DOCS_COMMENTS_COMPACT_MIN = SIDE_PANEL_DOCK_MIN;

export type DocsCommentsLayoutMode = SidePanelLayout;

export const resolveDocsCommentsLayoutMode = resolveSidePanelLayout;

/** Review panel starts closed on all tiers; auto-open when threads/suggestions exist is handled separately. */
export function shouldDefaultCommentsOpen(_layoutMode: DocsCommentsLayoutMode): boolean {
  return false;
}

/** Auto-open when threads appear applies only on the pinned sidebar tier. */
export function shouldAutoOpenCommentsForThreads(layoutMode: DocsCommentsLayoutMode): boolean {
  return layoutMode === "sidebar";
}

/** Draft compose always opens the active comments surface (sidebar or drawer). */
export function shouldAutoOpenCommentsForDraft(
  draftThread: unknown,
): draftThread is NonNullable<typeof draftThread> {
  return draftThread != null;
}

export const docsCommentsLayoutMediaQueries = sidePanelLayoutMediaQueries;

/** The shared right-panel layout (`sidebar-panel`), under the Docs name its callers use. */
export const useDocsCommentsLayout = useSidePanelLayout;
