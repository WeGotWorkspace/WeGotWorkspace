import type { Preview } from "@storybook/react-vite";
import { Fragment, createElement } from "react";
import { MINIMAL_VIEWPORTS } from "storybook/viewport";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import "../src/styles.css";
import "../src/provide-collab-content-codec";
// Scoped to Storybook Vitest — see reduced-motion.css
import "./reduced-motion.css";
import { DocsFilePreview } from "../src/docs-core/src/docs-file-preview";
import { FilePreviewMarkdownRendererProvider } from "../src/lib/file-preview/file-preview-markdown-renderer";
import { NotificationsInboxValueProvider } from "../src/lib/notifications/notifications-inbox-context";
import { registerBuiltinSettings } from "../src/settings-core/src/register-builtin-settings";
import { SettingsDialogProvider } from "../src/settings-core/src/settings-dialog-provider";
import {
  reachabilityFromShell,
  SettingsReachabilityProvider,
} from "../src/settings-core/src/settings-reachability";
import { AppToaster } from "../src/ui/sonner";
import { TooltipProvider } from "../src/ui/tooltip";

// Vitest storybook project defines STORYBOOK_REDUCED_MOTION=1 (vitest.config.ts).
// Set the attribute at load so play functions get `animation: none` before
// menus/dialogs try to unmount. Interactive `storybook dev` leaves it unset so
// height/opacity transitions run.
if (import.meta.env.STORYBOOK_REDUCED_MOTION === "1") {
  document.documentElement.setAttribute("data-storybook-reduced-motion", "");
}

const STORYBOOK_INBOX = {
  items: [] as const,
  unreadCount: 0,
  onOpenItem: () => undefined,
  onMarkAllRead: () => undefined,
  markReadWhere: async () => undefined,
  onEnablePush: () => undefined,
  pushEnabled: true,
  soundMuted: false,
  onToggleSoundMute: () => undefined,
  unreadArrivalNonce: 0,
};

const preview: Preview = {
  // The a11y gate (STORYBOOK_A11Y_GATE=1, CI and the done gate) holds the stories tagged
  // `vitest-ci` to zero violations. CI runs every story's play function too; the other
  // stories skip axe there, so their known violations do not fail it and cost no time.
  beforeEach: ({ tags, parameters }) => {
    if (import.meta.env.STORYBOOK_A11Y_GATE !== "1" || tags.includes("vitest-ci")) return;
    parameters.a11y = { ...parameters.a11y, test: "off" };
  },
  tags: ["autodocs"],
  decorators: [
    (Story, context) => {
      if (context.parameters.wegotworkspaceRouter) {
        return createElement(Fragment, null, createElement(Story), createElement(AppToaster));
      }

      const initialPath = (context.parameters.routerPath as string) ?? "/notes";

      const rootRoute = createRootRoute({
        component: () => {
          registerBuiltinSettings();
          return createElement(
            SettingsReachabilityProvider,
            { value: reachabilityFromShell({}) },
            createElement(SettingsDialogProvider, null, createElement(Outlet)),
          );
        },
      });

      const renderStory = () => createElement(Story);
      // Keep in sync with WORKSPACE_APP_IDS + auth/install shells so
      // `parameters.routerPath` (e.g. Themes stories) resolves without falling through.
      const routes = [
        createRoute({ getParentRoute: () => rootRoute, path: "/", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "login", component: renderStory }),
        createRoute({
          getParentRoute: () => rootRoute,
          path: "login/forgot",
          component: renderStory,
        }),
        createRoute({
          getParentRoute: () => rootRoute,
          path: "login/reset",
          component: renderStory,
        }),
        createRoute({ getParentRoute: () => rootRoute, path: "notes", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "calendar", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "contacts", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "tasks", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "drive", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "docs", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "sheets", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "install", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "settings", component: renderStory }),
        createRoute({
          getParentRoute: () => rootRoute,
          path: "settings/$section",
          component: renderStory,
        }),
        createRoute({ getParentRoute: () => rootRoute, path: "meet", component: renderStory }),
        createRoute({ getParentRoute: () => rootRoute, path: "admin", component: renderStory }),
      ];

      const routeTree = rootRoute.addChildren(routes);
      const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [initialPath] }),
      });

      return createElement(
        Fragment,
        null,
        createElement(RouterProvider, { router }),
        createElement(AppToaster),
      );
    },
    // Toolbar theme switch: same `data-theme` attribute the SPA sets before first paint.
    (Story, context) => {
      const theme = context.globals.theme === "dark" ? "dark" : "light";
      document.documentElement.dataset.theme = theme;
      return createElement(Story);
    },
    (Story) =>
      createElement(
        TooltipProvider,
        { delayDuration: 150 },
        createElement(
          NotificationsInboxValueProvider,
          { value: STORYBOOK_INBOX },
          // Same Markdown renderer for file previews as the shell provides.
          createElement(
            FilePreviewMarkdownRendererProvider,
            { renderer: DocsFilePreview },
            createElement(Story),
          ),
        ),
      ),
  ],
  parameters: {
    options: {
      storySort: {
        order: ["Foundations", "Themes", "UI", "Layout", "Features"],
      },
    },
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    viewport: {
      options: {
        ...MINIMAL_VIEWPORTS,
        phone375: {
          name: "Phone 375",
          styles: { width: "375px", height: "812px" },
          type: "mobile",
        },
        compactMonth: {
          name: "Compact month 390",
          styles: { width: "390px", height: "844px" },
          type: "mobile",
        },
        phone390: {
          name: "Phone 390",
          styles: { width: "390px", height: "844px" },
          type: "mobile",
        },
        laptop1280: {
          name: "Laptop 1280",
          styles: { width: "1280px", height: "800px" },
          type: "desktop",
        },
        desktop1440: {
          name: "Desktop 1440",
          styles: { width: "1440px", height: "900px" },
          type: "desktop",
        },
      },
    },

    a11y: {
      // 'todo' - show a11y violations in the test UI only
      // 'error' - fail CI on a11y violations (only `vitest-ci` stories; see beforeEach above)
      // 'off' - skip a11y checks entirely
      test: import.meta.env.STORYBOOK_A11Y_GATE === "1" ? "error" : "todo",
    },
    docs: {
      codePanel: true,
      source: {
        type: "code",
        excludeDecorators: true,
      },
    },
  },
  globalTypes: {
    theme: {
      description: "Colour theme",
      toolbar: {
        title: "Theme",
        icon: "mirror",
        items: [
          { value: "light", title: "Light", icon: "sun" },
          { value: "dark", title: "Dark", icon: "moon" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: "light",
  },
};

export default preview;
