import { useEffect, useState } from "react";
import type * as awarenessProtocol from "y-protocols/awareness";
import type { DocsCollabMeshPeer } from "./docs-collab-types";
import { listAwarenessPresencePeers } from "./docs-collab-presence-peers";

function samePeers(a: DocsCollabMeshPeer[], b: DocsCollabMeshPeer[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (peer, i) =>
        peer.id === b[i]!.id && peer.name === b[i]!.name && peer.username === b[i]!.username,
    )
  );
}

/**
 * The peers in the awareness. Awareness updates come on every caret move, mine included, and
 * every heartbeat: the same list keeps its identity, so the Docs workspace does not render again
 * on every key (#3308).
 */
export function useDocsCollabAwarenessPresence(
  awareness: awarenessProtocol.Awareness | null | undefined,
): DocsCollabMeshPeer[] {
  const [peers, setPeers] = useState<DocsCollabMeshPeer[]>([]);

  useEffect(() => {
    if (!awareness) {
      setPeers([]);
      return;
    }

    const refresh = () => {
      const next = listAwarenessPresencePeers(awareness);
      setPeers((current) => (samePeers(current, next) ? current : next));
    };

    refresh();
    awareness.on("update", refresh);
    return () => {
      awareness.off("update", refresh);
    };
  }, [awareness]);

  return peers;
}
