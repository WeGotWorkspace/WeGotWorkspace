import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import { escapeCommentIdForSelector } from "@/text-editor-core/src/text-editor-comment-commands";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import type { DocsSuggestionWithThread } from "@/text-editor-core/docs-collab/docs-suggestions-types";
import { ReviewMarkerDot } from "@/ui/review-marker-dot";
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

/** The first element (in document order) carrying each comment id and change id. */
function firstMarks(dom: HTMLElement): {
  comments: Map<string, Element>;
  changes: Map<string, Element>;
} {
  const comments = new Map<string, Element>();
  const changes = new Map<string, Element>();
  for (const el of dom.querySelectorAll("[data-comment-id], [data-change-id]")) {
    const comment = el.getAttribute("data-comment-id");
    if (comment !== null && !comments.has(comment)) comments.set(comment, el);
    const change = el.getAttribute("data-change-id");
    if (change !== null && !changes.has(change)) changes.set(change, el);
  }
  return { comments, changes };
}

function sameMarkers(a: readonly Marker[], b: readonly Marker[]): boolean {
  return (
    a.length === b.length &&
    a.every((m, i) => {
      const n = b[i]!;
      return m.key === n.key && m.top === n.top && m.left === n.left && m.active === n.active;
    })
  );
}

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
    // Nothing to mark: no walk over the editor's marks on every key.
    const anyOpen =
      threads.some((thread) => !thread.resolved && thread.messages.length > 0) ||
      suggestions.some((suggestion) => !suggestion.archived);
    if (!anyOpen) {
      setMarkers((previous) => (previous.length === 0 ? previous : []));
      return;
    }
    const hostRect = host.getBoundingClientRect();
    const dom = editor.view.dom;
    // The gap counts from the sheet's edge: the paper when there is one, otherwise the
    // text column's box, which has room on both sides. It never runs past the window.
    const edge = (dom.closest(".text-editor-sheet__surface") ?? dom).getBoundingClientRect().right;
    const left = Math.min(edge - hostRect.left + EDGE_GAP_PX, hostRect.width - EDGE_WINDOW_PX);

    // One pass over the editor for every mark: a query per thread costs a full document
    // walk each, twice per key press on a long document with many comments.
    const marks = firstMarks(dom);
    const found: Marker[] = [];
    const add = (kind: Marker["kind"], id: string, mark: Element | undefined, active: boolean) => {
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
      add("comment", thread.id, marks.comments.get(thread.id), thread.id === activeThreadId);
    }
    for (const suggestion of suggestions) {
      if (suggestion.archived) continue;
      const onlyRemoves =
        suggestion.parts.length > 0 && suggestion.parts.every((part) => part.type === "deletion");
      add(
        onlyRemoves ? "removal" : "suggestion",
        suggestion.changeId,
        marks.changes.get(suggestion.changeId),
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
    // Most key presses move no dot: keep the old list so nothing re-renders.
    setMarkers((previous) => (sameMarkers(previous, found) ? previous : found));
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
        <ReviewMarkerDot
          key={marker.key}
          kind={marker.kind}
          active={marker.active}
          label={
            marker.kind === "comment" ? labels.reviewMarkerComment : labels.reviewMarkerSuggestion
          }
          top={marker.top}
          left={marker.left}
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
