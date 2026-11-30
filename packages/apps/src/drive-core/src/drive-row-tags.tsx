import { useLayoutEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Tag } from "@/tag/src/tag";

/** At most this many chips are shown beside the "+n" button, as far as the cell has room. */
const ROW_TAG_LIMIT = 3;
/** Room kept for the "+n" button: it is always there when any tag is left out. */
const MORE_BUTTON_ROOM = 40;
const CHIP_GAP = 4;

/**
 * How many whole chips fit: the widths of the first `limit` chips, the room for the "+n"
 * button when some tag stays out, and the cell width. At least one chip is tried, but a chip
 * that does not fit is never cut off: it goes behind the "+n" button.
 */
export function fittingChipCount(
  widths: readonly number[],
  total: number,
  available: number,
): number {
  const limit = Math.min(widths.length, ROW_TAG_LIMIT);
  let used = 0;
  let count = 0;
  for (let i = 0; i < limit; i += 1) {
    const next = used + (i > 0 ? CHIP_GAP : 0) + (widths[i] ?? 0);
    // Every chip that is not shown, or any tag beyond the limit, needs the "+n" button.
    const leftOut = total - (i + 1);
    const reserve = leftOut > 0 ? CHIP_GAP + MORE_BUTTON_ROOM : 0;
    if (next + reserve > available) break;
    used = next;
    count = i + 1;
  }
  return count;
}

/**
 * The tags of a Drive or Docs row (#2402): up to three whole chips as the cell has room for,
 * then "+n" as a button that opens every tag of the item as chips (always there when a tag is
 * not shown). View only: tags are changed in the Details panel, the Tags dialog or the
 * selection bar.
 */
export function DriveRowTags({
  tags,
  showAllLabel = (count) => `Show all ${count} tags`,
}: {
  tags: readonly string[];
  showAllLabel?: (count: number) => string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [count, setCount] = useState(Math.min(tags.length, ROW_TAG_LIMIT));
  const key = tags.join("\n");

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const chips = [...el.querySelectorAll<HTMLElement>("[data-row-chip]")];
      const next = fittingChipCount(
        chips.map((chip) => chip.getBoundingClientRect().width),
        tags.length,
        el.getBoundingClientRect().width,
      );
      setCount((current) => (current === next ? current : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // `key` stands for the tag list's content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (tags.length === 0) return null;
  const candidates = tags.slice(0, ROW_TAG_LIMIT);
  const more = tags.length - count;
  return (
    <span className="drive-row-tags" data-testid="drive-row-tags" ref={ref}>
      {candidates.map((tag, index) => (
        // Chips beyond the fitting count stay in the DOM, out of sight, so they can be measured.
        <span
          key={tag}
          data-row-chip=""
          className={index < count ? undefined : "drive-row-tags__measure"}
        >
          <Tag label={tag} />
        </span>
      ))}
      {more > 0 ? (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="drive-row-tags__more"
              aria-label={showAllLabel(tags.length)}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            >{`+${more}`}</button>
          </PopoverTrigger>
          <PopoverContent
            frost
            align="start"
            sideOffset={6}
            className="drive-row-tags__all"
            // A portal's events bubble through React to the row: keep them off it.
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {tags.map((tag) => (
              <Tag key={tag} label={tag} />
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
    </span>
  );
}
