import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SideDrawer } from "@/ui/side-drawer";
import { SIDEBAR_PANEL_DRAWER_CLASS } from "./sidebar-panel";
import { useSidePanelLayout } from "./use-side-panel-layout";

export type SidePanelProps = {
  open: boolean;
  onClose: () => void;
  /** The drawer's accessible title. */
  title: string;
  children: ReactNode;
  /** Open as a drawer whatever the width (Calendar's list mode). Default: below 1160 px. */
  drawer?: boolean;
  /** Extra class on the docked panel. */
  className?: string;
  /** Extra class on the drawer sheet. */
  drawerClassName?: string;
  drawerContentClassName?: string;
};

/**
 * The right-hand panel's mount, shared by Calendar invitations, Docs review, Drive details
 * and version history: docked beside the content (always mounted, slides with `data-open`,
 * suite width `--side-panel-width`), or a SideDrawer over the page below 1160 px.
 * Put a `SidebarPanel` inside. With two in one panel slot, render the one that closes last
 * so its closed state slides off the edge.
 */
export function SidePanel({
  open,
  onClose,
  title,
  children,
  drawer,
  className,
  drawerClassName,
  drawerContentClassName,
}: SidePanelProps) {
  const layout = useSidePanelLayout();
  if (drawer ?? layout === "drawer") {
    return (
      <SideDrawer
        open={open}
        onClose={onClose}
        title={title}
        className={cn(SIDEBAR_PANEL_DRAWER_CLASS, drawerClassName)}
        contentClassName={drawerContentClassName}
      >
        {children}
      </SideDrawer>
    );
  }
  return (
    <div
      className={cn("workspace-app-layout__panel side-panel", className)}
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
      inert={!open || undefined}
    >
      {children}
    </div>
  );
}
