import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import { escapeCommentIdForSelector } from "@/text-editor-core/src/text-editor-comment-commands";
import { escapeTrackChangeIdForSelector } from "@/text-editor-core/src/text-editor-track-changes";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import type { DocsSuggestionWithThread } from "@/text-editor-core/docs-collab/docs-suggestions-types";
import "./docs-collab-review-markers.css";

type Marker = {
  key: string;
  /** A suggestion that only takes text away is its own kind: red, not green. */
  kind: "comment" | "suggestion" | "removal";
  id: string;
  top: number;
  left: number;
  active: boolean;
};

/** Dots closer than this (px) share a line; each one steps further out so none hide another. */
const SAME_LINE_PX = 10;
const DOT_STEP_PX = 18;
const EDGE_GAP_PX = 32;
/** The nearest a dot gets to the window's right edge. */
const EDGE_WINDOW_PX = 14;

export type DocsCollabReviewMarkersProps = {
  editor: Editor | null;
  labels: DocsUILabels;
  threads: DocsCommentThread[];
  suggestions: DocsSuggestionWithThread[];
  activeThreadId: string | null;
  activeChangeId: string | null;
  onOpenComment: (threadId: string, pos: number) => void;
  onOpenSuggestion: (changeId: string) => void;
};

/**
 * A dot in the margin, on the line of each open comment (amber) and suggestion (green).
 * One click opens its popover. Rendered inside the editor sheet, so it scrolls with the text.
 */
export function DocsCollabReviewMarkers({
  editor,
  labels,
  threads,
  suggestions,
  activeThreadId,
  activeChangeId,
  onOpenComment,
  onOpenSuggestion,
}: DocsCollabReviewMarkersProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [markers, setMarkers] = useState<Marker[]>([]);

  const measure = useCallback(() => {
    const host = hostRef.current;
    if (!editor || editor.isDestroyed || !host) return;
    const hostRect = host.getBoundingClientRect();
    const dom = editor.view.dom;
    // The gap counts from the sheet's edge: the paper when there is one, otherwise the
    // text column's box, which has room on both sides. It never runs past the window.
    const edge = (dom.closest(".text-editor-sheet__surface") ?? dom).getBoundingClientRect().right;
    const left = Math.min(edge - hostRect.left + EDGE_GAP_PX, hostRect.width - EDGE_WINDOW_PX);

    const found: Marker[] = [];
    const add = (kind: Marker["kind"], id: string, selector: string, active: boolean): void => {
      const mark = dom.querySelector(selector);
      if (!mark) return;
      const rect = mark.getBoundingClientRect();
      // The line the passage starts on: its first client rect, not the whole span's box.
      const first = mark.getClientRects()[0] ?? rect;
      found.push({
        key: `${kind}-${id}`,
        kind,
        id,
        top: first.top - hostRect.top + first.height / 2,
        left,
        active,
      });
    };

    for (const thread of threads) {
      if (thread.resolved || thread.messages.length === 0) continue;
      add(
        "comment",
        thread.id,
        `[data-comment-id="${escapeCommentIdForSelector(thread.id)}"]`,
        thread.id === activeThreadId,
      );
    }
    for (const suggestion of suggestions) {
      if (suggestion.archived) continue;
      const onlyRemoves =
        suggestion.parts.length > 0 && suggestion.parts.every((part) => part.type === "deletion");
      add(
        onlyRemoves ? "removal" : "suggestion",
        suggestion.changeId,
        `[data-change-id="${escapeTrackChangeIdForSelector(suggestion.changeId)}"]`,
        suggestion.changeId === activeChangeId,
      );
    }

    found.sort((a, b) => a.top - b.top);
    let run = 0;
    for (let i = 0; i < found.length; i += 1) {
      const previous = found[i - 1];
      run = previous && found[i]!.top - previous.top < SAME_LINE_PX ? run + 1 : 0;
      found[i]!.left += run * DOT_STEP_PX;
    }
    setMarkers(found);
  }, [activeChangeId, activeThreadId, editor, suggestions, threads]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  // Text edits and a resized window move the lines; a frame later the layout has settled.
  useEffect(() => {
    if (!editor) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    editor.on("update", schedule);
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(editor.view.dom);
    return () => {
      cancelAnimationFrame(frame);
      editor.off("update", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [editor, measure]);

  return (
    <div ref={hostRef} className="docs-collab-review-markers" aria-hidden={markers.length === 0}>
      {markers.map((marker) => (
        <button
          key={marker.key}
          type="button"
          className="docs-collab-review-markers__dot"
          data-kind={marker.kind}
          data-active={marker.active ? "true" : "false"}
          style={{ top: marker.top, left: marker.left }}
          aria-label={
            marker.kind === "comment" ? labels.reviewMarkerComment : labels.reviewMarkerSuggestion
          }
          // The editor keeps its caret; the click only opens the popover.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (marker.kind !== "comment") {
              onOpenSuggestion(marker.id);
              return;
            }
            const mark = editor?.view.dom.querySelector(
              `[data-comment-id="${escapeCommentIdForSelector(marker.id)}"]`,
            );
            const pos = mark && editor ? editor.view.posAtDOM(mark, 0) + 1 : 0;
            onOpenComment(marker.id, pos);
          }}
        />
      ))}
    </div>
  );
}
