import { isSidebarOverlayViewport } from "@/workspace-shell/src/sidebar-breakpoint";

/** Matches `--breakpoint-sidebar` / Calendar inbox dock (1160px). */
export const MEET_WORKSPACE_PANEL_FLEX_MIN = "72.5rem";

/** @deprecated Use {@link MEET_WORKSPACE_PANEL_FLEX_MIN}. */
export const MEET_CALL_CHAT_PANEL_FLEX_MIN = MEET_WORKSPACE_PANEL_FLEX_MIN;

/**
 * Calendar inbox starts closed. Meet’s right rail opens when it can flex in,
 * and stays closed when it would overlay.
 */
export function defaultMeetWorkspacePanelOpen(): boolean {
  return !isSidebarOverlayViewport();
}

/**
 * The right rail when the workspace mounts. Same as joining a call: open when
 * it fits beside the call, closed when it would cover it (a phone). Mounting
 * straight into an expanded call (a reload during a call) is no exception. An
 * open thread always shows.
 */
export function meetWorkspaceInitialPanelOpen({ threadOpen }: { threadOpen: boolean }): boolean {
  return threadOpen || defaultMeetWorkspacePanelOpen();
}

/** @deprecated Use {@link defaultMeetWorkspacePanelOpen}. */
export function defaultMeetCallChatOpen(): boolean {
  return defaultMeetWorkspacePanelOpen();
}
