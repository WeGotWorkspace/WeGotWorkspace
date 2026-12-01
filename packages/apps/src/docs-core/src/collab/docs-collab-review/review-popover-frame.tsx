import type { ReactNode } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/ui/popover";
import "./docs-collab-review-popover.css";

/** Anything that can say where it is: an element, or a rect worked out on demand. */
export type ReviewPopoverAnchor = { getBoundingClientRect: () => DOMRect };

export type ReviewPopoverFrameProps = {
  /** Held steady by the caller (a memo), so the popover is not re-anchored on every render. */
  anchorRef: { current: ReviewPopoverAnchor | null };
  ariaLabel: string;
  /** Outside press or Escape. */
  onDismiss: () => void;
  /**
   * A press on something that retargets the popover (another mark, a dot) must not dismiss
   * it first: that thing's own click does the switch.
   */
  retargets?: (target: Element) => boolean;
  /**
   * Focus moving elsewhere (the grid taking it back after a menu closed) does not dismiss;
   * only a press outside or Escape does.
   */
  ignoreFocusOutside?: boolean;
  kind: string;
  draft?: boolean;
  children: ReactNode;
};

/**
 * The frame of a review popover in Docs and Sheets: anchored to a passage or a cell, kept in
 * view, focus left to the card inside it (Radix would focus its first button, whose tooltip
 * would then pop open at once).
 */
export function ReviewPopoverFrame({
  anchorRef,
  ariaLabel,
  onDismiss,
  retargets,
  ignoreFocusOutside = false,
  kind,
  draft = false,
  children,
}: ReviewPopoverFrameProps) {
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        className="docs-collab-review-popover"
        side="bottom"
        align="start"
        sideOffset={10}
        collisionPadding={16}
        updatePositionStrategy="always"
        hideWhenDetached
        aria-label={ariaLabel}
        onInteractOutside={(event) => {
          const target = event.target;
          if (target instanceof Element && retargets?.(target)) event.preventDefault();
          if (ignoreFocusOutside && event.detail.originalEvent.type === "focusin") {
            event.preventDefault();
          }
        }}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        data-kind={kind}
        data-draft={draft ? "true" : "false"}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
