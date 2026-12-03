import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { writeNoteTitle } from "@/lib/collab/docs-collab-document-title";
import type {
  MailAPIOperations,
  MailDraftRoom,
  MailDraftRoomRequest,
} from "@/lib/models/mail-types";
import { encodeTitleSelection } from "@/text-editor-core/docs-collab/docs-collab-title-selection";
import { MAIL_BODY_FIELD } from "@/mail-core/src/use-mail-draft-room";

const RELAY = "story-relay";

/** Two Y.Docs and two awareness instances that pass everything to each other, like a server would. */
function connect(
  a: { ydoc: Y.Doc; awareness: Awareness },
  b: { ydoc: Y.Doc; awareness: Awareness },
): () => void {
  const docs = (from: Y.Doc, to: Y.Doc) => {
    const handler = (update: Uint8Array, origin: unknown) => {
      if (origin !== RELAY) Y.applyUpdate(to, update, RELAY);
    };
    from.on("update", handler);
    return () => from.off("update", handler);
  };
  const states = (from: Awareness, to: Awareness) => {
    const handler = (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
      if (origin === RELAY) return;
      applyAwarenessUpdate(
        to,
        encodeAwarenessUpdate(from, [...added, ...updated, ...removed]),
        RELAY,
      );
    };
    from.on("update", handler);
    return () => from.off("update", handler);
  };
  const offs = [
    docs(a.ydoc, b.ydoc),
    docs(b.ydoc, a.ydoc),
    states(a.awareness, b.awareness),
    states(b.awareness, a.awareness),
  ];
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc), RELAY);
  return () => offs.forEach((off) => off());
}

const PEER_TEXT =
  " I checked the logs: the link expires after 15 minutes, and yours was sent twice. I will resend one right away.";

/** A colleague who types at the end of the text with a visible caret, then goes quiet. */
function startPeer(peer: { ydoc: Y.Doc; awareness: Awareness }): () => void {
  let index = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const text = peer.ydoc.getText(MAIL_BODY_FIELD.key);
  const showCaret = () => {
    const at = text.length;
    peer.awareness.setLocalStateField(
      MAIL_BODY_FIELD.selectionField,
      encodeTitleSelection(peer.ydoc, { anchor: at, head: at }, MAIL_BODY_FIELD.key),
    );
  };
  const step = () => {
    if (index >= PEER_TEXT.length) return;
    text.insert(text.length, PEER_TEXT[index]);
    index += 1;
    showCaret();
    timer = setTimeout(step, 70);
  };
  timer = setTimeout(() => {
    showCaret();
    timer = setTimeout(step, 800);
  }, 600);
  return () => clearTimeout(timer);
}

/**
 * Opens an in-memory room for a Team draft. A reopened stored draft has a colleague in it
 * (Priya), who types with a live caret; a new draft starts alone. The real backend joins the
 * collab server instead (`useDocsCollab`).
 */
export function openStoryDraftRoom(request: MailDraftRoomRequest): MailDraftRoom {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const user = { name: "Alex Morgan", color: "#2563eb" };
  awareness.setLocalStateField("user", user);
  writeNoteTitle(ydoc, request.subject, "note-title");
  writeNoteTitle(ydoc, request.body, MAIL_BODY_FIELD.key);

  const stops: Array<() => void> = [];
  if (request.draftThreadId) {
    const peerDoc = new Y.Doc();
    const peerAwareness = new Awareness(peerDoc);
    peerAwareness.setLocalStateField("user", { name: "Priya Nair", color: "#d9480f" });
    stops.push(connect({ ydoc, awareness }, { ydoc: peerDoc, awareness: peerAwareness }));
    stops.push(startPeer({ ydoc: peerDoc, awareness: peerAwareness }));
    stops.push(() => peerAwareness.destroy());
  }
  return {
    ydoc,
    awareness,
    user,
    destroy: () => {
      stops.forEach((stop) => stop());
      awareness.destroy();
    },
  };
}

export const withStoryDraftRooms = (
  ops: Required<MailAPIOperations>,
): Required<MailAPIOperations> => ({
  ...ops,
  openDraftRoom: openStoryDraftRoom,
});
