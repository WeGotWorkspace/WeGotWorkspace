import { memo, useContext, useEffect, useRef, useState } from "react";
import { ProjectFilterSelect } from "@/projects-ui/src/project-filter-select";
import { useProjectCollaborator } from "@/lib/projects/use-project-collaborator";
import { LogOut, Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { AppRailAccountPortal, AppRailAccountSlotContext } from "@/app-rail/src/app-rail-account";
import { IconButton } from "@/button/src/button";
import { offlineStatusText, useConnectivity } from "@/hooks/use-connectivity";
import { useNotificationsInbox } from "@/lib/notifications/notifications-inbox-context";
import { useInboxBadgePulseAttr } from "@/lib/notifications/use-inbox-badge-pulse";
import { SidebarLogo } from "@/sidebar-logo/src/sidebar-logo";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { workspaceUserInitials, type WorkspaceSession } from "@/lib/workspace/workspace-session";
import { cn } from "@/lib/utils";
import "@/workspace-shell/src/workspace-app-layout.css";

type WorkspaceAppLayoutBaseProps = {
  style?: React.CSSProperties;
  className?: string;
};

/** Full-width row of arbitrary nodes (e.g. drive + legacy stories). */
export type WorkspaceAppLayoutFlatProps = WorkspaceAppLayoutBaseProps & {
  children: React.ReactNode;
  sidebar?: undefined;
  main?: undefined;
  mainHeader?: undefined;
  mainNotice?: undefined;
};

/** Sidebar + main column with optional header and a scrollable body (settings, admin). */
export type WorkspaceAppLayoutSplitProps = WorkspaceAppLayoutBaseProps & {
  sidebar: React.ReactNode;
  main: React.ReactNode;
  mainHeader?: React.ReactNode;
  /** Between the header and the scroll area, so it stays in view (e.g. `NoticeBar`). */
  mainNotice?: React.ReactNode;
  /** Optional right-hand panel (e.g. docs comments sidebar). */
  panel?: React.ReactNode;
  /**
   * Main pads the status bar and home indicator itself (full-bleed Meet guest
   * lobby and call stage). Every other main gets the shared safe-area padding.
   */
  mainOwnsSafeArea?: boolean;
  children?: undefined;
};

export type WorkspaceAppLayoutProps = WorkspaceAppLayoutFlatProps | WorkspaceAppLayoutSplitProps;

function isSplitLayout(props: WorkspaceAppLayoutProps): props is WorkspaceAppLayoutSplitProps {
  return "sidebar" in props && "main" in props;
}

type WorkspaceSidebarProps = {
  open: boolean;
  children: React.ReactNode;
};

type WorkspaceBrandHeaderProps = {
  onCloseMobile: () => void;
  showAppSwitcher?: boolean;
  appSwitcher?: React.ReactNode;
  closeButtonHoverClassName?: string;
};

type WorkspaceUserFooterProps = {
  name: string;
  /** Fallback mark text when `name` is empty; `UserAvatar` derives initials from the resolved name. */
  initials: string;
  /** Optional second line (e.g. email) under the display name. */
  detailLine?: string;
  onLogoutClick?: () => void;
  /** Force connectivity state (Storybook/tests). When omitted, uses {@link useConnectivity}. */
  online?: boolean;
};

type WorkspaceSidebarToggleProps = {
  open: boolean;
  onToggle: () => void;
};

export function WorkspaceAppLayout(props: WorkspaceAppLayoutProps) {
  const { style, className } = props;
  return (
    <div className={cn("workspace-columns notes-root", className)} style={style}>
      {isSplitLayout(props) ? (
        <>
          {props.sidebar}
          <section
            className="workspace-app-layout__main"
            data-owns-safe-area={props.mainOwnsSafeArea ? "" : undefined}
          >
            {props.mainHeader != null ? (
              <header className="workspace-app-layout__main-header">{props.mainHeader}</header>
            ) : null}
            {props.mainNotice ?? null}
            <div className="workspace-app-layout__main-scroll">
              <div className="workspace-app-layout__main-content">{props.main}</div>
            </div>
          </section>
          {props.panel ?? null}
        </>
      ) : (
        props.children
      )}
    </div>
  );
}

export function WorkspaceSidebar({ open, children }: WorkspaceSidebarProps) {
  return (
    <aside
      data-open={open}
      className={`fixed sidebar:static z-40 inset-y-0 left-0 shrink-0 flex flex-col border-r shadow-2xl sidebar:shadow-none transition-[translate,margin,border-width] duration-[var(--panel-overlay-duration)] ease-[var(--panel-overlay-ease)] overflow-hidden will-change-transform ${
        open
          ? "translate-x-0 w-72 sidebar:w-64"
          : "-translate-x-full w-72 sidebar:w-64 sidebar:-ml-64 sidebar:border-r-0"
      }`}
      style={{
        backgroundColor: "var(--workspace-sidebar-bg, var(--workspace-sidebar-surface))",
        borderColor:
          "var(--workspace-sidebar-border-color, color-mix(in oklab, var(--workspace-foreground) 15%, transparent))",
        color: "var(--workspace-sidebar-color, var(--workspace-foreground))",
      }}
    >
      {children}
    </aside>
  );
}

export function WorkspaceBrandHeader({
  onCloseMobile,
  showAppSwitcher = true,
  appSwitcher,
  closeButtonHoverClassName = "hover:bg-[color-mix(in_oklab,var(--workspace-foreground)_8%,transparent)]",
}: WorkspaceBrandHeaderProps) {
  return (
    <SidebarLogo
      onCloseMobile={onCloseMobile}
      showAppSwitcher={showAppSwitcher}
      appSwitcher={appSwitcher}
      closeButtonHoverClassName={closeButtonHoverClassName}
    />
  );
}

export function WorkspaceUserFooter({
  name,
  initials,
  detailLine,
  onLogoutClick,
  online: onlineOverride,
}: WorkspaceUserFooterProps) {
  const { online: hookOnline, offlineReason } = useConnectivity();
  const online = onlineOverride ?? hookOnline;
  const offlineText = offlineStatusText(offlineReason);
  const connectivityAnnouncement = useConnectivityAnnouncement(online, offlineText);
  // Beside the app rail the account is the rail's foot button. The card is then not
  // rendered at all, so the page has one connectivity marker (`data-connectivity`).
  const accountInRail = useContext(AppRailAccountSlotContext) != null;
  const trimmedName = name.trim();
  const trimmedDetailLine = detailLine?.trim() ?? "";
  const trimmedInitials = initials.trim();
  const hasIdentity = trimmedName.length > 0 || trimmedDetailLine.length > 0;
  if (!hasIdentity) return null;
  const avatarName = trimmedName || trimmedInitials;
  const handleLogout = () => onLogoutClick?.();
  const connectivityLabel = online ? "online" : "offline";
  return (
    <>
      {/*
       * Where the app rail shows, the account lives at its foot. Here, in the one
       * account primitive, so every sidebar gets it.
       */}
      <AppRailAccountPortal name={trimmedName} initials={trimmedInitials} onLogout={handleLogout} />
      {/* Outside the card: it must keep announcing when the card is not rendered. */}
      <span role="status" className="sr-only">
        {connectivityAnnouncement}
      </span>
      {accountInRail ? null : (
        <div className="workspace-app-layout__user-footer">
          {/* Green = online; amber = the signed-in user is offline (pending syncs are blue). */}
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                className="workspace-app-layout__user-identity"
                data-connectivity={connectivityLabel}
              >
                <UserAvatar
                  displayName={avatarName}
                  subtitle={
                    online ? (
                      trimmedDetailLine || undefined
                    ) : (
                      <span className="italic">{offlineText}</span>
                    )
                  }
                  presence={online ? "online" : "away"}
                  ariaLabel={`${avatarName} avatar, ${online ? "online" : offlineText.toLowerCase()}`}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent>{online ? "Online" : offlineText}</TooltipContent>
          </Tooltip>
          <IconButton
            label="Log out"
            icon={<LogOut />}
            onClick={handleLogout}
            variant="outline"
            size="md"
          />
        </div>
      )}
    </>
  );
}

/** Announces connectivity flips after mount (not the initial state). */
function useConnectivityAnnouncement(online: boolean, offlineText: string): string {
  const [announcement, setAnnouncement] = useState("");
  const previousOnline = useRef(online);

  useEffect(() => {
    if (previousOnline.current === online) return;
    previousOnline.current = online;
    setAnnouncement(online ? "Back online" : offlineText);
  }, [online, offlineText]);

  return announcement;
}

type WorkspaceSidebarAccountFooterProps = {
  session: WorkspaceSession;
  onLogout?: () => void;
  /** Optional second line under the display name. Defaults to username. */
  detailLine?: string;
};

/** The account card at the foot of every app sidebar (Settings lives in the first section). */
export function WorkspaceSidebarAccountFooter({
  session,
  onLogout,
  detailLine,
}: WorkspaceSidebarAccountFooterProps) {
  const { external, collaborator } = useProjectCollaborator();
  return (
    <div className="workspace-sidebar-account-footer">
      {/* Someone from outside is in no Team: a file guest has nothing to filter by (Epic #2840);
          a Project collaborator filters by their Projects (#2841 chunk G). */}
      {!external || collaborator ? <ProjectFilterSelect /> : null}
      <WorkspaceUserFooter
        name={session.user.displayName}
        initials={workspaceUserInitials(session.user)}
        detailLine={detailLine ?? session.user.username}
        onLogoutClick={onLogout}
      />
    </div>
  );
}

export function WorkspaceSidebarScrim({ open, onClick }: { open: boolean; onClick: () => void }) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-30 bg-black/30 sidebar:hidden animate-in fade-in duration-[var(--panel-overlay-duration)]"
      onClick={onClick}
    />
  );
}

/** Dim behind a right-hand `workspace-app-layout__panel` while it overlays (not when docked). */
export function WorkspacePanelScrim({ open, onClick }: { open: boolean; onClick: () => void }) {
  if (!open) return null;
  return <div className="workspace-app-layout__panel-scrim" onClick={onClick} aria-hidden />;
}

/** Memoised: the header around it renders on every selection, the toggle only when it changes. */
export const WorkspaceSidebarToggle = memo(function WorkspaceSidebarToggle({
  open,
  onToggle,
}: WorkspaceSidebarToggleProps) {
  const inbox = useNotificationsInbox();
  const unreadCount = inbox?.unreadCount ?? 0;
  const showUnreadDot = !open && unreadCount > 0;
  const pulseAttr = useInboxBadgePulseAttr(inbox?.unreadArrivalNonce);
  const label = open
    ? "Hide sidebar"
    : showUnreadDot
      ? `Show sidebar (${unreadCount} unread)`
      : "Show sidebar";
  return (
    <IconButton
      label={label}
      onClick={onToggle}
      icon={
        <>
          <Menu className="size-4 sidebar:hidden" />
          {open ? (
            <PanelLeftClose className="size-4 hidden sidebar:block" />
          ) : (
            <PanelLeftOpen className="size-4 hidden sidebar:block" />
          )}
        </>
      }
      variant="outline"
      size="md"
      active={open}
      aria-pressed={open}
      className="workspace-sidebar-toggle shrink-0"
      data-unread={showUnreadDot ? "" : undefined}
      data-pulse={pulseAttr}
    />
  );
});
