import { cn } from "@/lib/utils";
import { docsCollabLabels } from "@/text-editor-core/docs-collab/docs-collab-labels";
import { PeopleStack } from "@/share-ui/people-stack";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import type { DocsCollabMeshPeer } from "./docs-collab-types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import "@/text-editor-core/docs-collab/docs-collab-presence.css";

export type DocsCollabPresenceProps = {
  /** The other people in the document right now; you are not listed. */
  peers: DocsCollabMeshPeer[];
  connectingPeers?: DocsCollabMeshPeer[];
  warningPeers?: DocsCollabMeshPeer[];
  className?: string;
};

export function DocsCollabPresence({
  peers,
  connectingPeers = [],
  warningPeers = [],
  className,
}: DocsCollabPresenceProps) {
  const connectingNames = connectingPeers.map((peer) => peer.name).join(", ");
  const warningNames = warningPeers.map((peer) => peer.name).join(", ");
  const connectingSummary =
    connectingPeers.length === 1
      ? docsCollabLabels.presenceConnectingOne
      : docsCollabLabels.presenceConnectingMany(connectingPeers.length);
  const unreachableSummary =
    warningPeers.length === 1
      ? docsCollabLabels.presenceUnreachableOne
      : docsCollabLabels.presenceUnreachableMany(warningPeers.length);
  return (
    <div className={cn("docs-collab-presence", className)} aria-label="Connected editors">
      {/* The same avatars as a Team's members, in the colour each person has elsewhere. */}
      <PeopleStack
        people={peers.map((peer) => ({
          username: peer.username ?? peer.name,
          displayName: peer.name,
          presence: "online" as const,
        }))}
        heading={docsCollabLabels.presencePeersHeading}
        moreLabel={docsCollabLabels.presencePeersMore}
      />
      {connectingPeers.length > 0 ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="docs-collab-presence__chip docs-collab-presence__chip--overlap">
              <UserAvatar
                displayName={docsCollabLabels.presenceConnectingAvatar}
                compact
                size="xs"
                fallback="..."
                className="docs-collab-presence__avatar docs-collab-presence__avatar--connecting"
                ariaLabel={connectingSummary}
                presence="pending"
              />
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {connectingNames
              ? docsCollabLabels.presenceWithNames(connectingSummary, connectingNames)
              : connectingSummary}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {warningPeers.length > 0 ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="docs-collab-presence__chip docs-collab-presence__chip--overlap">
              <UserAvatar
                displayName={docsCollabLabels.presenceUnreachableAvatar}
                compact
                size="xs"
                fallback="!"
                className="docs-collab-presence__avatar docs-collab-presence__avatar--warning"
                ariaLabel={unreachableSummary}
              />
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {warningNames
              ? docsCollabLabels.presenceWithNames(unreachableSummary, warningNames)
              : unreachableSummary}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}
