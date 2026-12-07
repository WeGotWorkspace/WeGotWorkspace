import { Bug, Users, Video } from "lucide-react";
import { AdminConnectionServers } from "@/admin-core/src/admin-connection-servers";
import { Callout } from "@/callout/src/callout";
import { MEET_MAX_PEERS_RANGE, splitIceUrlRows } from "@/admin-core/src/admin-settings-form-utils";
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

/** Radix Select needs a non-empty value; this one stands for "follow the default". */
const DEFAULT_CAP = "default";

const CAP_CHOICES = Array.from(
  { length: MEET_MAX_PEERS_RANGE.max - MEET_MAX_PEERS_RANGE.min + 1 },
  (_, index) => String(MEET_MAX_PEERS_RANGE.min + index),
);

function MaxPeersSelect({
  value,
  fallback,
  onChange,
}: {
  value: string;
  fallback: number;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value === "" ? DEFAULT_CAP : value}
      onValueChange={(next) => onChange(next === DEFAULT_CAP ? "" : next)}
    >
      <CollectionGhostSelectTrigger id="admin-realtime-max-peers" label={<SelectValue />} />
      <SelectContent align="end">
        <SelectItem value={DEFAULT_CAP}>{`Default (${fallback})`}</SelectItem>
        {CAP_CHOICES.map((choice) => (
          <SelectItem key={choice} value={choice}>
            {choice}
          </SelectItem>
        ))}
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
  // The default follows "Pass video on in large calls" below, as the server does.
  const maxPeersDefault = form.relayTree ? form.maxPeersDefaultRelayTree : form.maxPeersDefault;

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
        <FieldLabelRow
          layout="inline"
          label="People per call"
          description={`Each Team member who joins costs everyone in the call about 2 requests, each guest about 5. Default: ${form.maxPeersDefault} (${form.maxPeersDefaultRelayTree} with Pass video on).`}
          htmlFor="admin-realtime-max-peers"
        >
          <MaxPeersSelect
            value={form.maxPeers}
            fallback={maxPeersDefault}
            onChange={(maxPeers) => choose({ maxPeers })}
          />
        </FieldLabelRow>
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
        <FeatureRow
          label="Pass video on in large calls"
          desc="With more than four people, fast computers pass video on, so the person everyone watches uploads less."
          value={form.relayTree}
          onChange={(next) => choose({ relayTree: next })}
        />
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
