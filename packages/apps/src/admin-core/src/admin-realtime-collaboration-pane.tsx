import { Bug, Users, Video } from "lucide-react";
import { AdminConnectionServers } from "@/admin-core/src/admin-connection-servers";
import { Callout } from "@/callout/src/callout";
import { effectiveMaxPeers, splitIceUrlRows } from "@/admin-core/src/admin-settings-form-utils";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { Tag } from "@/tag/src/tag";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import { VIDEO_PROFILE_LABELS, VIDEO_PROFILES_RANKED } from "@/lib/rtc/video-profile";
import { FeatureRow } from "@/admin-core/src/admin-workspace-widgets";
import { useAdminSettingsEditor } from "@/admin-core/src/use-admin-settings-autosave";
import type { AdminControllerState } from "@/admin-core/src/use-admin-controller";

export type AdminRealtimeCollaborationPaneProps = {
  controller: AdminControllerState;
};

function VideoProfileSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <CollectionGhostSelectTrigger id={id} label={<SelectValue />} />
      <SelectContent align="end">
        {VIDEO_PROFILES_RANKED.map((profile) => (
          <SelectItem key={profile} value={profile}>
            {VIDEO_PROFILE_LABELS[profile]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The cap without or with "Pass video on in large calls"; the higher one needs the switch. */
function MaxPeersSelect({
  value,
  low,
  high,
  highAllowed,
  onChange,
}: {
  value: number;
  low: number;
  high: number;
  highAllowed: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={String(value)} onValueChange={onChange}>
      <CollectionGhostSelectTrigger id="admin-realtime-max-peers" label={<SelectValue />} />
      <SelectContent align="end">
        <SelectItem value={String(low)}>{String(low)}</SelectItem>
        <SelectItem value={String(high)} disabled={!highAllowed}>
          {String(high)}
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

export function AdminRealtimeCollaborationPane({
  controller,
}: AdminRealtimeCollaborationPaneProps) {
  const form = controller.settingsForm;
  const { choose } = useAdminSettingsEditor();
  const relayReady = form.turnSecretSet && splitIceUrlRows(form.turnUrls).some((url) => url !== "");
  // What the server serves: a stored higher cap shows the lower one while the switch is off.
  const maxPeers = effectiveMaxPeers(form);
  // With both caps the same there is nothing to choose.
  const onlyCap =
    form.maxPeersWithoutRelayTree === form.maxPeersWithRelayTree
      ? form.maxPeersWithRelayTree
      : null;
  const costs =
    "Each Team member who joins costs everyone in the call about 2 requests, each guest about 5.";

  return (
    <>
      {form.turnStaticCredentialsPresent ? (
        <Callout
          className="admin-pane-callout"
          severity="warning"
          title="The relay is off"
          message="This server still has a TURN username and password from an older release. Enter a shared secret to turn the relay back on and remove them."
        />
      ) : null}

      <AdminConnectionServers controller={controller} />

      <WorkspacePageSection title="Calls" icon={<Users aria-hidden />}>
        <p className="workspace-page-section__lead">
          Shared hosts often block a browser that sends more than 60 requests a minute.
        </p>
        {onlyCap !== null ? (
          <FieldLabelRow layout="inline" label="People per call" description={costs}>
            <span className="admin-row-readonly">Up to {onlyCap} people per call</span>
          </FieldLabelRow>
        ) : (
          <FieldLabelRow
            layout="inline"
            label="People per call"
            description={`${costs} ${form.maxPeersWithRelayTree} needs Pass video on.`}
            htmlFor="admin-realtime-max-peers"
          >
            <MaxPeersSelect
              value={maxPeers}
              low={form.maxPeersWithoutRelayTree}
              high={form.maxPeersWithRelayTree}
              highAllowed={form.relayTree}
              onChange={(next) => choose({ maxPeers: next })}
            />
          </FieldLabelRow>
        )}
        <FeatureRow
          label="Pass video on in large calls"
          desc="With more than four people, fast computers pass video on, so the person everyone watches uploads less."
          value={form.relayTree}
          onChange={(next) => choose({ relayTree: next })}
        />
      </WorkspacePageSection>

      <WorkspacePageSection title="Video quality" icon={<Video aria-hidden />}>
        <p className="workspace-page-section__lead">
          Caps for video only. Each call picks its own quality, up to these.
        </p>
        <FieldLabelRow
          layout="inline"
          label="Highest quality"
          description="Audio only turns cameras off."
          htmlFor="admin-realtime-max-video-profile"
        >
          <VideoProfileSelect
            id="admin-realtime-max-video-profile"
            value={form.maxVideoProfile}
            onChange={(value) => choose({ maxVideoProfile: value })}
          />
        </FieldLabelRow>
        {relayReady ? (
          <FieldLabelRow
            layout="inline"
            label="Highest quality over the relay"
            description="Relayed video uses your bandwidth."
            htmlFor="admin-realtime-max-video-profile-relay"
          >
            <VideoProfileSelect
              id="admin-realtime-max-video-profile-relay"
              value={form.maxVideoProfileRelay}
              onChange={(value) => choose({ maxVideoProfileRelay: value })}
            />
          </FieldLabelRow>
        ) : null}
      </WorkspacePageSection>

      <WorkspacePageSection title="Troubleshooting" icon={<Bug aria-hidden />}>
        <p className="workspace-page-section__lead">Applies when people reload.</p>
        <FeatureRow
          label="Detailed connection logs"
          desc="Writes connection details to the browser console. Turn off when done."
          value={form.rtcDebugLogging}
          onChange={(next) => choose({ rtcDebugLogging: next })}
        />
        <FeatureRow
          label="Always use the relay"
          desc="Sends all traffic through TURN. Uses more bandwidth."
          value={relayReady ? form.rtcForceRelay : false}
          disabled={!relayReady}
          labelAccessory={
            relayReady ? undefined : (
              <Tag label="Needs TURN" className="admin-feature-row__status-tag" />
            )
          }
          onChange={(next) => choose({ rtcForceRelay: next })}
        />
      </WorkspacePageSection>
    </>
  );
}
