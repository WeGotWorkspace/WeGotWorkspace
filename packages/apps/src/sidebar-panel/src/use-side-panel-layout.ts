import * as React from "react";

/**
 * Below this width a right-hand panel opens as a SideDrawer over the page; at or above
 * it docks beside the content. Calendar invitations, Docs review and version history
 * share the one breakpoint.
 */
export const SIDE_PANEL_DOCK_MIN = 1160;

export type SidePanelLayout = "drawer" | "sidebar";

export function resolveSidePanelLayout(width: number): SidePanelLayout {
  return width < SIDE_PANEL_DOCK_MIN ? "drawer" : "sidebar";
}

export function sidePanelLayoutMediaQueries() {
  return {
    drawer: `(max-width: ${SIDE_PANEL_DOCK_MIN - 1}px)`,
    sidebar: `(min-width: ${SIDE_PANEL_DOCK_MIN}px)`,
  };
}

/** Docked panel or drawer, following the viewport. */
export function useSidePanelLayout(): SidePanelLayout {
  const [layout, setLayout] = React.useState<SidePanelLayout>(() =>
    typeof window === "undefined" ? "sidebar" : resolveSidePanelLayout(window.innerWidth),
  );

  React.useEffect(() => {
    const mqlDrawer = window.matchMedia(sidePanelLayoutMediaQueries().drawer);
    const sync = () => setLayout(resolveSidePanelLayout(window.innerWidth));
    mqlDrawer.addEventListener("change", sync);
    sync();
    return () => mqlDrawer.removeEventListener("change", sync);
  }, []);

  return layout;
}
