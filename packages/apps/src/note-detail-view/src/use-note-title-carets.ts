import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  NOTE_TITLE_FIELD,
  encodeTitleSelection,
  type CollabTextField,
  listRemoteTitleCarets,
  type RemoteTitleCaret,
  type TitleSelection,
} from "@/text-editor-core/docs-collab/docs-collab-title-selection";
import {
  useNoteCollabPresence,
  useNoteCollabYDoc,
  type NoteCollabPresence,
} from "@/note-detail-view/src/use-note-title-field";

/** Events after which the textarea selection may have moved. */
const SELECTION_EVENTS = ["focus", "select", "input", "keyup", "pointerup", "selectionchange"];

/**
 * Title carets for the open note. Publishes this tab's title selection while
 * the title has focus (`publish`), and returns the other participants' carets.
 */
export function useNoteTitleCarets(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  {
    publish,
    field = NOTE_TITLE_FIELD,
  }: {
    publish: boolean;
    /** The bound `Y.Text` and its awareness field. Notes' title by default. */
    field?: CollabTextField;
  },
): RemoteTitleCaret[] {
  const ydoc = useNoteCollabYDoc();
  const presence = useNoteCollabPresence();
  usePublishTitleSelection(
    textareaRef,
    ydoc,
    publish ? (presence?.awareness ?? null) : null,
    field,
  );
  return useRemoteTitleCarets(ydoc, presence, field);
}

function usePublishTitleSelection(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  ydoc: Y.Doc | null,
  awareness: Awareness | null,
  { key, selectionField }: CollabTextField,
): void {
  useEffect(() => {
    const element = textareaRef.current;
    if (!element || !ydoc || !awareness) return;
    let last: string | undefined;
    // Where the current selection started, for browsers that report no direction.
    let anchor: number | null = null;
    const set = (state: ReturnType<typeof encodeTitleSelection>) => {
      const serialized = JSON.stringify(state);
      if (serialized === last) return;
      last = serialized;
      awareness.setLocalStateField(selectionField, state);
    };
    const publishSelection = () => {
      if (element.ownerDocument.activeElement !== element) return;
      const selection = textareaSelectionEnds(
        element.selectionStart,
        element.selectionEnd,
        element.selectionDirection,
        anchor,
      );
      anchor = selection.anchor;
      set(encodeTitleSelection(ydoc, selection, key));
    };
    const clear = () => {
      anchor = null;
      set(null);
    };
    // The first typed letter creates the title type after the input event.
    // A remote update is skipped: the textarea value has not caught up yet.
    const onDocUpdate = (_update: Uint8Array, _origin: unknown, _doc: Y.Doc, tr: Y.Transaction) => {
      if (tr.local) publishSelection();
    };

    for (const type of SELECTION_EVENTS) element.addEventListener(type, publishSelection);
    element.addEventListener("blur", clear);
    // Chrome fires `selectionchange` for text fields on the document only.
    element.ownerDocument.addEventListener("selectionchange", publishSelection);
    ydoc.on("update", onDocUpdate);
    publishSelection();
    return () => {
      for (const type of SELECTION_EVENTS) element.removeEventListener(type, publishSelection);
      element.removeEventListener("blur", clear);
      element.ownerDocument.removeEventListener("selectionchange", publishSelection);
      ydoc.off("update", onDocUpdate);
      if (last !== undefined) clear();
    };
  }, [textareaRef, ydoc, awareness, key, selectionField]);
}

/**
 * Anchor and head of a textarea selection. macOS browsers report the
 * direction of a mouse selection as `none` either way, so then the end that
 * matches where the selection started (`previousAnchor`) is the anchor, and
 * the caret is at the other end. Without that, a selection reads forward.
 */
export function textareaSelectionEnds(
  start: number,
  end: number,
  direction: "forward" | "backward" | "none" | null,
  previousAnchor: number | null,
): TitleSelection {
  if (start === end) return { anchor: start, head: start };
  if (direction === "backward") return { anchor: end, head: start };
  if (direction === "none" && previousAnchor === end) return { anchor: end, head: start };
  return { anchor: start, head: end };
}

function useRemoteTitleCarets(
  ydoc: Y.Doc | null,
  presence: NoteCollabPresence | null,
  field: CollabTextField,
): RemoteTitleCaret[] {
  const [carets, setCarets] = useState<RemoteTitleCaret[]>([]);

  useEffect(() => {
    if (!ydoc || !presence) {
      setCarets([]);
      return;
    }
    const { awareness, localUserName } = presence;
    let last = "";
    const refresh = () => {
      const next = listRemoteTitleCarets(
        ydoc,
        awareness.getStates(),
        {
          clientId: awareness.clientID,
          userName: localUserName,
        },
        field,
      );
      const serialized = JSON.stringify(next);
      if (serialized === last) return;
      last = serialized;
      setCarets(next);
    };
    refresh();
    awareness.on("change", refresh);
    ydoc.on("update", refresh);
    return () => {
      awareness.off("change", refresh);
      ydoc.off("update", refresh);
    };
  }, [ydoc, presence, field]);

  return carets;
}

/**
 * Keeps this person's own selection in place while someone else edits the same field. A
 * controlled textarea whose value changes under it puts the caret at the end, so a colleague
 * typing would drag it away and typing would land in the wrong place. Just before a remote
 * change the selection is noted as Yjs relative positions; after the new value is in the
 * textarea it is put back where the same characters are now. `value` is the text shown.
 */
export function useKeepSelectionOnRemoteEdit(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  { key }: CollabTextField,
  value: string,
): void {
  const ydoc = useNoteCollabYDoc();
  const noted = useRef<{
    start: unknown;
    end: unknown;
    direction: "forward" | "backward" | "none";
  } | null>(null);

  useEffect(() => {
    if (!ydoc) return;
    const note = (transaction: Y.Transaction) => {
      const element = textareaRef.current;
      if (transaction.local || !element || element.ownerDocument.activeElement !== element) return;
      if (!ydoc.share.has(key)) return;
      const text = ydoc.getText(key);
      // Attached to the character on the left: a colleague typing at the same spot stays after it.
      const at = (index: number) =>
        Y.relativePositionToJSON(
          Y.createRelativePositionFromTypeIndex(text, Math.min(index, text.length), -1),
        );
      noted.current = {
        start: at(element.selectionStart),
        end: at(element.selectionEnd),
        direction: element.selectionDirection,
      };
    };
    ydoc.on("beforeTransaction", note);
    return () => ydoc.off("beforeTransaction", note);
  }, [ydoc, key, textareaRef]);

  useLayoutEffect(() => {
    const element = textareaRef.current;
    const saved = noted.current;
    noted.current = null;
    if (!ydoc || !element || !saved || element.ownerDocument.activeElement !== element) return;
    const text = ydoc.getText(key);
    const index = (json: unknown) => {
      const absolute = Y.createAbsolutePositionFromRelativePosition(
        Y.createRelativePositionFromJSON(json),
        ydoc,
      );
      return absolute && absolute.type === text ? absolute.index : null;
    };
    const start = index(saved.start);
    const end = index(saved.end);
    if (start === null || end === null) return;
    if (element.selectionStart !== start || element.selectionEnd !== end) {
      element.setSelectionRange(start, end, saved.direction);
    }
  }, [value, ydoc, key, textareaRef]);
}
