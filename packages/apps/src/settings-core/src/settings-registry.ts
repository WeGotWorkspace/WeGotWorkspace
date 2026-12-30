import type { ReactNode } from "react";
import { isExternalAccount } from "@/lib/api/wgw/external-account";
import type { WorkspaceAppId } from "@/lib/workspace-app-icons";
import type { SettingsReachabilityContext } from "@/settings-core/src/settings-reachability";
import type {
  SettingsGroup,
  SettingsPanelGroup,
  SettingsPanelId,
} from "@/lib/models/settings-types";
import type { SettingsMcpGrantsState } from "@/settings-core/src/use-settings-mcp-grants";
import type { SettingsProfileFormController } from "@/settings-core/src/use-settings-profile-form";

export type SettingsSliceRenderProps = {
  profile: SettingsProfileFormController;
  assistants: SettingsMcpGrantsState;
  memberships: SettingsGroup[];
};

export type SettingsSlice = {
  id: string;
  panelIds: SettingsPanelId[];
  reachable?: (ctx: SettingsReachabilityContext) => boolean;
  /**
   * Offered to someone from outside who works on a Project (#2841 chunk G). Everything else
   * (app passwords, offline, assistants, incoming email, Contacts, diagnostics, license) is a
   * colleague's only, and the server refuses it to a guest too.
   */
  forCollaborators?: boolean;
  render: (props: SettingsSliceRenderProps) => ReactNode;
  /**
   * Starts loading the slice's lazy code. {@link preloadSettingsPanel} calls it for every
   * slice of a panel at once, so a panel's chunks do not load one after another (#3272).
   */
  preload?: () => Promise<void>;
};

export type SettingsPanel = {
  id: SettingsPanelId;
  label: string;
  description: string;
  icon: ReactNode;
  group: SettingsPanelGroup;
  appId?: WorkspaceAppId;
  reachable?: (ctx: SettingsReachabilityContext) => boolean;
  /** Profile, memberships, and assistants read the Settings API. Local panes skip it. */
  needsSettingsApi?: boolean;
  /** When false, omit from Settings sidebar. Footer still uses `appId` when set. */
  showInNav?: boolean;
};

const panels = new Map<SettingsPanelId, SettingsPanel>();
const slices = new Map<string, SettingsSlice>();
let builtinRegistered = false;

function sliceIsReachable(slice: SettingsSlice, ctx: SettingsReachabilityContext): boolean {
  if (isExternalAccount() && slice.forCollaborators !== true) return false;
  return slice.reachable == null || slice.reachable(ctx);
}

function panelGatePasses(panel: SettingsPanel, ctx: SettingsReachabilityContext): boolean {
  return panel.reachable == null || panel.reachable(ctx);
}

export function panelIsVisible(panel: SettingsPanel, ctx: SettingsReachabilityContext): boolean {
  return panelGatePasses(panel, ctx) && slicesFor(panel.id, ctx).length > 0;
}

export function markBuiltinSettingsRegistered(): boolean {
  if (builtinRegistered) return false;
  builtinRegistered = true;
  return true;
}

export function registerPanel(panel: SettingsPanel): void {
  if (panels.has(panel.id)) {
    throw new Error(`Settings panel "${panel.id}" is already registered`);
  }
  panels.set(panel.id, panel);
}

export function registerSlice(slice: SettingsSlice): void {
  if (slices.has(slice.id)) {
    throw new Error(`Settings slice "${slice.id}" is already registered`);
  }
  slices.set(slice.id, slice);
}

export function getSettingsPanel(id: SettingsPanelId): SettingsPanel | undefined {
  return panels.get(id);
}

export function isSettingsPanelId(id: string): boolean {
  return panels.has(id);
}

export function slicesFor(
  panelId: SettingsPanelId,
  ctx: SettingsReachabilityContext,
): SettingsSlice[] {
  return [...slices.values()].filter(
    (slice) => slice.panelIds.includes(panelId) && sliceIsReachable(slice, ctx),
  );
}

/**
 * Starts loading the code of every slice of a panel; safe to call more than once. Resolves
 * when they have all loaded (or failed: the panel shows that when it renders).
 */
export function preloadSettingsPanel(panelId: SettingsPanelId): Promise<void> {
  const loads = [...slices.values()]
    .filter((slice) => slice.panelIds.includes(panelId))
    .map((slice) => slice.preload?.());
  return Promise.allSettled(loads).then(() => undefined);
}

/** Starts loading every slice's code, so moving between panels does not wait. */
export function preloadAllSettingsPanels(): void {
  for (const slice of slices.values()) void slice.preload?.().catch(() => undefined);
}

export function panelsForNav(ctx: SettingsReachabilityContext): SettingsPanel[] {
  return [...panels.values()].filter(
    (panel) => panel.showInNav !== false && panelIsVisible(panel, ctx),
  );
}

export function panelForApp(
  appId: WorkspaceAppId,
  ctx: SettingsReachabilityContext,
): SettingsPanel | undefined {
  return [...panels.values()].find((panel) => panel.appId === appId && panelIsVisible(panel, ctx));
}

export function resetSettingsRegistryForTests(): void {
  panels.clear();
  slices.clear();
  builtinRegistered = false;
}
