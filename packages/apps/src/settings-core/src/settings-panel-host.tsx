import { Fragment, Suspense } from "react";
import { SettingsPanePlaceholder } from "@/settings-core/src/settings-pane-placeholder";
import type { SettingsReachabilityContext } from "@/settings-core/src/settings-reachability";
import {
  preloadSettingsPanel,
  slicesFor,
  type SettingsSliceRenderProps,
} from "@/settings-core/src/settings-registry";
import type { SettingsPanelId } from "@/lib/models/settings-types";

const EMPTY_SLICE_PROPS = { memberships: [] } as unknown as SettingsSliceRenderProps;

export function SettingsPanelHost({
  panelId,
  ctx,
  slices = EMPTY_SLICE_PROPS,
}: {
  panelId: SettingsPanelId;
  ctx: SettingsReachabilityContext;
  slices?: SettingsSliceRenderProps;
}) {
  // The panes load lazily (`register-builtin-settings`): one boundary per panel, so its
  // slices appear together. Their chunks start loading side by side here: React would
  // otherwise only reach the next lazy slice once the one before it has loaded.
  void preloadSettingsPanel(panelId);
  return (
    <Suspense fallback={<SettingsPanePlaceholder />}>
      {slicesFor(panelId, ctx).map((slice) => (
        <Fragment key={slice.id}>{slice.render(slices)}</Fragment>
      ))}
    </Suspense>
  );
}
