import type { ReactNode } from "react";
import { SidebarSegmentedNewMenu } from "@/sidebar-segmented-new-menu/src/sidebar-segmented-new-menu";
import { useItemsWithAppSettingsRow } from "@/app-sidebar/src/app-sidebar-primary";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import type { MenuItemProps } from "@/menu-item/src/menu-item";
import type { DropdownMenuItemProps } from "@/menu-dropdown/src/dropdown-menu";
import { WorkspaceSidebarAccountFooter } from "@/workspace-shell/src/workspace-app-layout";
import type { WorkspaceAppId } from "@/lib/workspace-app-icons";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import { wgwIsGuestSession } from "@/lib/api/wgw/http";

export type DocsHomeSidebarProps = {
  /** The file app this home belongs to (Docs, Sheets): its settings and its name. */
  appId?: WorkspaceAppId;
  appName?: string;
  open: boolean;
  onCloseMobile: () => void;
  showNewDocument: boolean;
  onNewDocument: () => void;
  newDocumentLabel: string;
  newDocumentMenuLabel: string;
  /** More ways to make a Doc, such as Import docx file(s) (#1619). */
  newDocumentMenuItems?: readonly DropdownMenuItemProps[];
  session: WorkspaceSession;
  onLogout?: () => void;
  primaryItems: MenuItemProps[];
  driveItems: MenuItemProps[];
  drivesSectionLabel: string;
  /** Project folders, in a section of their own. */
  projectItems?: MenuItemProps[];
  projectsSectionLabel?: string;
  /** The Tags section (#2402), under the Projects. */
  tagsSection?: ReactNode;
};

/** New-document button, view sections, drives, and the signed-in user. */
export function DocsHomeSidebar({
  appId = "docs",
  appName = "Docs",
  open,
  onCloseMobile,
  showNewDocument,
  onNewDocument,
  newDocumentLabel,
  newDocumentMenuLabel,
  newDocumentMenuItems = [],
  session,
  onLogout,
  primaryItems,
  driveItems,
  drivesSectionLabel,
  projectItems = [],
  projectsSectionLabel = "",
  tagsSection = null,
}: DocsHomeSidebarProps) {
  // Without a primary button there is no menu for Settings: it is the first section's last row.
  const firstItems = useItemsWithAppSettingsRow(appId, primaryItems, !showNewDocument);
  return (
    <AppSidebar
      settingsAppId={appId}
      open={open}
      onCloseMobile={onCloseMobile}
      appSwitchDisabled={wgwIsGuestSession()}
      appSwitchSubtitle={appName}
      primaryButton={
        showNewDocument ? (
          <SidebarSegmentedNewMenu
            mainLabel={newDocumentLabel}
            menuLabel={newDocumentMenuLabel}
            onMainAction={onNewDocument}
            items={newDocumentMenuItems}
          />
        ) : undefined
      }
      footer={<WorkspaceSidebarAccountFooter session={session} onLogout={onLogout} />}
    >
      <SidebarSection items={firstItems} />
      {driveItems.length > 0 ? (
        <SidebarSection title={drivesSectionLabel} items={driveItems} />
      ) : null}
      {projectItems.length > 0 ? (
        <SidebarSection title={projectsSectionLabel} items={projectItems} />
      ) : null}
      {tagsSection}
    </AppSidebar>
  );
}
