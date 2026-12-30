import { WorkspaceLiveAppShell } from "@/lib/live/workspace-live-app-shell";
import { SettingsPanelHost } from "@/settings-core/src/settings-panel-host";
import { useSettingsReachability } from "@/settings-core/src/settings-reachability";
import type { SettingsPanel } from "@/settings-core/src/settings-registry";
import { useSettingsAPI } from "@/settings-core/src/use-settings-api";
import { useSettingsController } from "@/settings-core/src/use-settings-controller";

/**
 * What the Settings dialog shows under its title: the panel's slices, with the Settings API
 * and the profile form for a panel that needs them. `SettingsDialogProvider` loads this
 * module when a panel opens (#3272).
 */
export function SettingsDialogBody({ panel }: { panel: SettingsPanel }) {
  return panel.needsSettingsApi ? (
    <SettingsDialogApiBody panel={panel} />
  ) : (
    <SettingsDialogLocalBody panel={panel} />
  );
}

function SettingsDialogLocalBody({ panel }: { panel: SettingsPanel }) {
  const ctx = useSettingsReachability();
  return <SettingsPanelHost panelId={panel.id} ctx={ctx} />;
}

function SettingsDialogApiBody({ panel }: { panel: SettingsPanel }) {
  const { phase, error, retry, successVersion, data, operations } = useSettingsAPI();
  const ctx = useSettingsReachability();

  return (
    <WorkspaceLiveAppShell
      phase={phase}
      error={error}
      retry={retry}
      errorTitle="Could not load settings"
      successVersion={successVersion}
      render={() => (
        <SettingsDialogApiPanel panel={panel} data={data} operations={operations} ctx={ctx} />
      )}
    />
  );
}

function SettingsDialogApiPanel({
  panel,
  data,
  operations,
  ctx,
}: {
  panel: SettingsPanel;
  data: ReturnType<typeof useSettingsAPI>["data"];
  operations: ReturnType<typeof useSettingsAPI>["operations"];
  ctx: ReturnType<typeof useSettingsReachability>;
}) {
  const controller = useSettingsController({ data, operations });
  return (
    <SettingsPanelHost
      panelId={panel.id}
      ctx={ctx}
      slices={{
        profile: controller.profile,
        assistants: controller.assistants,
        memberships: controller.memberships,
      }}
    />
  );
}
