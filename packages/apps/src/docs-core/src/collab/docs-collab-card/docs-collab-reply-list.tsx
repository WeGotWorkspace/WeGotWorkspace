import { useEffect, useRef, useState } from "react";
import { Button } from "@/button/src/button";
import type { DocsCommentMessage } from "@/text-editor-core/docs-collab/docs-comments-types";
import { DocsCollabMessageReply } from "./docs-collab-message-reply";

/** A thread shows this many latest replies; older ones fold behind one button. */
export const DOCS_COLLAB_REPLIES_SHOWN = 3;

export type DocsCollabReplyListProps = {
  messages: DocsCommentMessage[];
  className: string;
  showEarlierLabel: (count: number) => string;
};

/**
 * The replies under a comment or suggestion. A long thread opens on its latest
 * replies, older ones sit behind "Show N earlier", and a new reply scrolls into view.
 */
export function DocsCollabReplyList({
  messages,
  className,
  showEarlierLabel,
}: DocsCollabReplyListProps) {
  const [expanded, setExpanded] = useState(false);
  const firstId = messages[0]?.id;
  const listRef = useRef<HTMLUListElement>(null);
  const hiddenCount = expanded ? 0 : Math.max(messages.length - DOCS_COLLAB_REPLIES_SHOWN, 0);
  const visible = hiddenCount > 0 ? messages.slice(hiddenCount) : messages;
  const latestId = messages[messages.length - 1]?.id;

  // A reply that arrives while the thread is open scrolls into view; opening does not.
  const seenLatestRef = useRef(latestId);
  // One list serves successive threads in a popover: a new thread starts folded and unscrolled.
  const seenFirstRef = useRef(firstId);
  if (seenFirstRef.current !== firstId) {
    seenFirstRef.current = firstId;
    seenLatestRef.current = latestId;
    if (expanded) setExpanded(false);
  }
  useEffect(() => {
    if (seenLatestRef.current === latestId) return;
    seenLatestRef.current = latestId;
    listRef.current?.lastElementChild?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [latestId]);

  if (messages.length === 0) return null;

  return (
    <ul ref={listRef} className={`${className} docs-collab-reply-list`} aria-live="polite">
      {hiddenCount > 0 ? (
        <li>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setExpanded(true);
            }}
          >
            {showEarlierLabel(hiddenCount)}
          </Button>
        </li>
      ) : null}
      {visible.map((message) => (
        <li key={message.id}>
          <DocsCollabMessageReply message={message} />
        </li>
      ))}
    </ul>
  );
}
