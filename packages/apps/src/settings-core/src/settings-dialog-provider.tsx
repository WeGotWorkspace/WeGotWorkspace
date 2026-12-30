import { Suspense, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/button/src/button";
import {
  getSettingsPanel,
  preloadSettingsPanel,
  type SettingsPanel,
} from "@/settings-core/src/settings-registry";
import { settingsNavigateTarget } from "@/settings-core/src/settings-section";
import type { BuiltinPanelId } from "@/lib/models/settings-types";
import { AutosaveStatusProvider, AutosaveStatusTag } from "@/ui/autosave-status";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { SettingsDialogContext } from "@/settings-core/src/settings-dialog-context";
import { useWorkspaceAppSettingsEntry } from "@/settings-core/src/use-workspace-app-settings-entry";
import { AppSettingsEntryContext } from "@/lib/settings/app-settings-entry";
import { OpenSettingsPanelContext } from "@/lib/settings/open-settings-panel";
import { SettingsPanePlaceholder } from "@/settings-core/src/settings-pane-placeholder";
import { settingsLazyPane } from "@/settings-core/src/settings-lazy-load";
import "@/settings-core/src/settings-workspace.css";

/**
 * The panel's content, its Settings API load and the profile form load when a panel
 * opens, not with the app shell (#3272): they carry zod and react-hook-form.
 */
const SettingsDialogBody = settingsLazyPane(() =>
  import("@/settings-core/src/settings-dialog-body").then((module) => module.SettingsDialogBody),
);

/**
 * How long a click waits for the dialog's code before the dialog opens anyway, with the
 * placeholder. Cached chunks come well inside it, so the dialog opens complete.
 */
const OPEN_WAIT_MS = 200;

/** The dialog body and the panel's panes load side by side, not one after the other. */
function preloadDialogPanel(panel: SettingsPanel): Promise<void> {
  const loads = Promise.allSettled([
    SettingsDialogBody.preload(),
    preloadSettingsPanel(panel.id),
  ]).then(() => undefined);
  return Promise.race([loads, new Promise<void>((done) => setTimeout(done, OPEN_WAIT_MS))]);
}

export {
  useSettingsDialog,
  type SettingsDialogApi,
} from "@/settings-core/src/settings-dialog-context";

/**
 * Where focus goes back to when the dialog closes: the element that opened it, or,
 * for an option in a menu (which is gone once the menu closes), the menu's trigger.
 */
function focusReturnTarget(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement)) return null;
  const menu = active.closest('[role="menu"]');
  const triggerId = menu?.getAttribute("aria-labelledby");
  const trigger = triggerId ? document.getElementById(triggerId) : null;
  return trigger instanceof HTMLElement ? trigger : active;
}

export function SettingsDialogProvider({ children }: { children: ReactNode }): ReactNode {
  const router = useRouter();
  const [panel, setPanel] = useState<SettingsPanel | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(true);
  // The latest open or switch wins: one still waiting for its code is dropped.
  const showRequestRef = useRef(0);

  const showWhenLoaded = useCallback((next: SettingsPanel) => {
    const request = ++showRequestRef.current;
    void preloadDialogPanel(next).then(() => {
      if (showRequestRef.current === request) setPanel(next);
    });
  }, []);

  const openRegisteredPanel = useCallback(
    (next: SettingsPanel) => {
      openerRef.current = focusReturnTarget(document.activeElement);
      restoreFocusRef.current = true;
      showWhenLoaded(next);
    },
    [showWhenLoaded],
  );

  const openPanel = useCallback(
    (id: BuiltinPanelId) => {
      const next = getSettingsPanel(id);
      if (!next) return;
      openRegisteredPanel(next);
    },
    [openRegisteredPanel],
  );

  const closeDialog = useCallback((restoreFocus: boolean) => {
    restoreFocusRef.current = restoreFocus;
    showRequestRef.current += 1;
    setPanel(null);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        openerRef.current?.focus();
      });
    }
  }, []);

  const openInSettings = useCallback(() => {
    if (!panel) return;
    const target = settingsNavigateTarget(panel.id);
    closeDialog(false);
    void router.navigate({ ...target }).then(() => {
      router.history.flush?.();
      requestAnimationFrame(() => {
        const heading = document.querySelector(".settings-workspace .view-header__title");
        if (heading instanceof HTMLElement) {
          heading.focus();
        }
      });
    });
  }, [closeDialog, panel, router]);

  const dialogOpen = panel !== null;
  const showPanel = useCallback(
    (id: BuiltinPanelId) => {
      const next = getSettingsPanel(id);
      if (!next) return;
      if (dialogOpen) {
        showWhenLoaded(next);
        return;
      }
      void router.navigate({ ...settingsNavigateTarget(next.id) });
    },
    [dialogOpen, router, showWhenLoaded],
  );

  const openPanelById = useCallback(
    (id: string) => {
      const next = getSettingsPanel(id);
      if (next) openRegisteredPanel(next);
    },
    [openRegisteredPanel],
  );

  const api = useMemo(
    () => ({ openPanel, openRegisteredPanel, showPanel }),
    [openPanel, openRegisteredPanel, showPanel],
  );
  const onCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault();
    if (restoreFocusRef.current) {
      openerRef.current?.focus();
    }
  }, []);

  return (
    <SettingsDialogContext.Provider value={api}>
      <AppSettingsEntryContext.Provider value={useWorkspaceAppSettingsEntry}>
        <OpenSettingsPanelContext.Provider value={openPanelById}>
          {children}
        </OpenSettingsPanelContext.Provider>
      </AppSettingsEntryContext.Provider>
      <Dialog
        open={panel !== null}
        onOpenChange={(open) => {
          if (open) return;
          showRequestRef.current += 1;
          setPanel(null);
        }}
      >
        {panel ? (
          <SettingsDialogChrome
            // A panel on the Settings API and a device panel do not share save state.
            key={panel.needsSettingsApi ? "api" : "local"}
            panel={panel}
            onDismiss={() => closeDialog(true)}
            onOpenInSettings={openInSettings}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            <Suspense fallback={<SettingsPanePlaceholder />}>
              <SettingsDialogBody panel={panel} />
            </Suspense>
          </SettingsDialogChrome>
        ) : null}
      </Dialog>
    </SettingsDialogContext.Provider>
  );
}

type SettingsDialogFrameProps = {
  panel: SettingsPanel;
  onDismiss: () => void;
  onOpenInSettings: () => void;
  onCloseAutoFocus: (event: Event) => void;
  children: ReactNode;
};

function SettingsDialogChrome({
  panel,
  onDismiss,
  onOpenInSettings,
  onCloseAutoFocus,
  children,
}: SettingsDialogFrameProps) {
  return (
    <AutosaveStatusProvider>
      <DialogContent
        className="sm:max-w-2xl settings-workspace"
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader end={<AutosaveStatusTag />}>
          <DialogTitle>{panel.label}</DialogTitle>
        </DialogHeader>
        {children}
        <DialogFooter
          start={
            <Button
              type="button"
              variant="ghost"
              label="Open in Settings"
              trailingIcon={<ArrowUpRight aria-hidden />}
              onClick={onOpenInSettings}
            />
          }
        >
          <Button type="button" variant="primary" label="Done" onClick={onDismiss} />
        </DialogFooter>
      </DialogContent>
    </AutosaveStatusProvider>
  );
}
