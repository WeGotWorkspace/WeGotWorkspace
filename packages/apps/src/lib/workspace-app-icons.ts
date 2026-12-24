/** Workspace product ids that have branded launcher / PWA icons under `/app-icons/`. */
export const WORKSPACE_APP_IDS = [
  "notes",
  "calendar",
  "contacts",
  "tasks",
  "drive",
  "docs",
  "sheets",
  "settings",
  "meet",
  "mail",
  "admin",
] as const;

export type WorkspaceAppId = (typeof WORKSPACE_APP_IDS)[number];

/**
 * Future app icons stored under `/app-icons/` but not wired in the home grid or switcher yet.
 * Source artwork: reminders and ai (vector SVG in `src/assets/app-icons/`).
 */
export const WORKSPACE_FUTURE_APP_ICON_IDS = ["reminders", "ai"] as const;

/** Sampled from launcher tile artwork. PWA window chrome uses `WORKSPACE_PWA_THEME_COLORS`. */
export const WORKSPACE_APP_ACCENT: Record<WorkspaceAppId, string> = {
  notes: "#ffc800",
  calendar: "#ba9689",
  contacts: "#0045ff",
  tasks: "#ffbdc2",
  drive: "#16853b",
  docs: "#0045ff",
  sheets: "#8ace00",
  settings: "#003311",
  meet: "#962fa8",
  mail: "#de4b0e",
  admin: "#003311",
};

const APPLE_TOUCH_SIZE = 180;

/**
 * Canonical vector artwork for in-app UI — `/app-icons/{app}.svg`.
 * Install manifests do not use this file. WebKit prefers apple-touch-icon when
 * it is in the document head, and otherwise reads the generated PNGs. The SVG
 * fills use `var(--app-icon-layer-*)`, which are unreliable in an external image.
 */
export function workspaceAppIconUiSrc(appId: WorkspaceAppId): string {
  return `/app-icons/${appId}.svg`;
}

/**
 * Rounded tab icon — `/app-icons/{app}-favicon.svg`. The tile artwork clipped to
 * the tile radius by `generate-pwa-icons.mjs`; browser tabs do not round icons.
 */
export function workspaceAppIconFaviconSrc(appId: WorkspaceAppId): string {
  return `/app-icons/${appId}-favicon.svg`;
}

/**
 * 180×180 PNG for `<link rel="apple-touch-icon">`, rendered from the SVG by `generate-pwa-icons.mjs`.
 * WebKit uses that link when it is in the document head. This shell injects it
 * from the router, so a client that only reads the raw HTML still depends on
 * the manifest PNGs.
 */
export function workspaceAppIconAppleTouchSrc(appId: WorkspaceAppId): string {
  return `/pwa-icons/${appId}-${APPLE_TOUCH_SIZE}.png`;
}

/**
 * In-app suite mark — `/app-icons/home.svg`.
 * Navy + cream artwork for the home grid and switch trigger. The `/` install
 * PNGs and `/app-icons/home-favicon.svg` are rendered from `home-pwa.svg`.
 */
export function workspaceHomeIconUiSrc(): string {
  return "/app-icons/home.svg";
}

/** Suite / Meet dark-surface accent — keep in sync with `--workspace-home-bg`. */
export const WORKSPACE_HOME_ACCENT = "#1B1D3A";

/**
 * @deprecated Prefer `workspaceAppIconUiSrc` (in-app SVG) or `workspaceAppIconAppleTouchSrc` (180 PNG).
 */
export function workspaceAppIconSrc(appId: WorkspaceAppId, size = APPLE_TOUCH_SIZE): string {
  return size === APPLE_TOUCH_SIZE
    ? workspaceAppIconAppleTouchSrc(appId)
    : workspaceAppIconUiSrc(appId);
}

export function isWorkspaceAppId(value: string): value is WorkspaceAppId {
  return (WORKSPACE_APP_IDS as readonly string[]).includes(value);
}

/** Capitalized product label for chrome (app switch, toasts) — `docs` → `Docs`. */
export function workspaceAppLabel(appId: WorkspaceAppId): string {
  return appId.charAt(0).toUpperCase() + appId.slice(1);
}

/**
 * Resolve the active suite app label from a pathname the same way
 * {@link AppSwitchButton} infers its subtitle from the route.
 * Falls back to `Workspace` on home / login / unknown paths.
 */
export function workspaceAppLabelFromPath(pathname: string): string {
  const match = WORKSPACE_APP_IDS.find(
    (id) => pathname === `/${id}` || pathname.startsWith(`/${id}/`),
  );
  return match ? workspaceAppLabel(match) : "Workspace";
}
