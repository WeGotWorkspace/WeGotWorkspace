import "./review-marker-dot.css";

/** What the dot marks: a comment, a suggestion, or a suggestion that only takes text away. */
export type ReviewMarkerKind = "comment" | "suggestion" | "removal";

export type ReviewMarkerDotProps = {
  kind: ReviewMarkerKind;
  /** Its popover or card is open: the dot grows and carries a soft ring. */
  active: boolean;
  label: string;
  /** Position inside a host that is `position: absolute` (the dot is centred on it). */
  top: number;
  left: number;
  onClick: () => void;
};

/**
 * The dot beside a passage or a cell that has a comment or suggestion, in Docs and Sheets.
 * Small on screen, with a larger hit area (28px mouse, 44px finger).
 */
export function ReviewMarkerDot({ kind, active, label, top, left, onClick }: ReviewMarkerDotProps) {
  return (
    <button
      type="button"
      className="review-marker-dot"
      data-kind={kind}
      data-active={active ? "true" : "false"}
      style={{ top, left }}
      aria-label={label}
      // The editor or grid keeps its caret; the click only opens the card.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    />
  );
}
