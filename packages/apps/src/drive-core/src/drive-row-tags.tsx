import { type SyntheticEvent, useLayoutEffect, useRef, useState } from "react";
import type { DriveFile } from "@/lib/files/drive-models";
import { driveRowTagsLabels } from "@/drive-core/src/drive-tag-labels";
import { isValidNewTag } from "@/lib/tags/tag-rules";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Tag, TagGroup } from "@/tag/src/tag";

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

/** Editing tags in a list row's Tags cell (from {@link useTagDialog}). */
export type RowTagEditor = {
  canEdit: (file: DriveFile) => boolean;
  onAdd: (file: DriveFile, tag: string) => Promise<unknown> | void;
  onRemove: (file: DriveFile, tag: string) => Promise<unknown> | void;
  /** Every tag in use, offered while typing. */
  suggestions: readonly string[];
};

export type DriveRowTagsLabels = {
  showAll: (count: number) => string;
  edit: (tags: readonly string[]) => string;
  add: string;
  addAria: string;
  removeAria: (label: string) => string;
  rejectHint: string;
};

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * The tags of a Drive or Docs row (#2402): up to three whole chips as the cell has room for,
 * then "+n" (always there when a tag is not shown). Where the person may tag the item, the
 * whole cell opens an editor in place (the same chips, field and suggestions as the Tags
 * dialog); otherwise "+n" opens every tag as chips, view only.
 */
export function DriveRowTags({
  tags,
  labels = driveRowTagsLabels,
  editor,
}: {
  tags: readonly string[];
  labels?: DriveRowTagsLabels;
  /** Given when the person may tag this row: the cell edits in place. */
  editor?: {
    onAdd: (tag: string) => Promise<unknown> | void;
    onRemove: (tag: string) => Promise<unknown> | void;
    suggestions: readonly string[];
    /** The list keeps one editor open at a time: whether this row's is the one. */
    open: boolean;
    onOpenChange: (open: boolean) => void;
  };
}) {
  const ref = useRef<HTMLElement | null>(null);
  const setRef = (el: HTMLElement | null) => {
    ref.current = el;
  };
  const [count, setCount] = useState(Math.min(tags.length, ROW_TAG_LIMIT));
  // Opened with the mouse: closing puts focus back without a ring (Escape included).
  const openedByPointer = useRef(false);
  const key = tags.join("\n");
  // The cell is a button where it edits and a span where it does not: measure the new one.
  const editable = Boolean(editor);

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
  }, [key, editable]);

  if (tags.length === 0 && !editor) return null;
  const candidates = tags.slice(0, ROW_TAG_LIMIT);
  const more = tags.length - count;
  const chips = candidates.map((tag, index) => (
    // Chips beyond the fitting count stay in the DOM, out of sight, so they can be measured.
    <span
      key={tag}
      data-row-chip=""
      className={index < count ? undefined : "drive-row-tags__measure"}
    >
      <Tag label={tag} size="lg" />
    </span>
  ));

  if (editor) {
    return (
      <Popover open={editor.open} onOpenChange={editor.onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="drive-row-tags drive-row-tags--editable"
            data-testid="drive-row-tags"
            aria-label={labels.edit(tags)}
            ref={setRef}
            onPointerDown={() => {
              openedByPointer.current = true;
            }}
            onBlur={(event) => {
              delete event.currentTarget.dataset.quietFocus;
            }}
            onClick={stop}
            onDoubleClick={stop}
            // Enter and Space press the cell, not the row (which would open the item); arrows
            // and Escape still reach the list's keymap.
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            }}
          >
            {/* Hugs the chips, so the keyboard focus ring sits around them, not the whole cell. */}
            <span className="drive-row-tags__focus">
              {chips}
              {more > 0 ? <span className="drive-row-tags__more">{`+${more}`}</span> : null}
              {tags.length === 0 ? (
                <span className="drive-row-tags__add" aria-hidden>
                  {labels.addAria}
                </span>
              ) : null}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          frost
          align="start"
          sideOffset={6}
          className="drive-row-tags__editor"
          // A portal's events bubble through React to the row: keep them off it.
          onClick={stop}
          onDoubleClick={stop}
          onKeyDown={stop}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={() => {
            const trigger = ref.current;
            if (trigger && openedByPointer.current) trigger.dataset.quietFocus = "";
            openedByPointer.current = false;
          }}
        >
          <TagGroup
            size="lg"
            tags={[...tags]}
            readonly={false}
            keepAdding
            suggestions={[...editor.suggestions]}
            acceptTag={isValidNewTag}
            rejectHint={labels.rejectHint}
            addPlaceholder={labels.add}
            addAriaLabel={labels.addAria}
            removeAriaLabelFor={labels.removeAria}
            onAddTag={(tag) => void editor.onAdd(tag)}
            onRemoveTag={(tag) => void editor.onRemove(tag)}
          />
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <span className="drive-row-tags" data-testid="drive-row-tags" ref={setRef}>
      {chips}
      {more > 0 ? (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="drive-row-tags__more"
              aria-label={labels.showAll(tags.length)}
              onClick={stop}
              onDoubleClick={stop}
            >{`+${more}`}</button>
          </PopoverTrigger>
          <PopoverContent
            frost
            align="start"
            sideOffset={6}
            className="drive-row-tags__all"
            // A portal's events bubble through React to the row: keep them off it.
            onClick={stop}
            onDoubleClick={stop}
          >
            {tags.map((tag) => (
              <Tag key={tag} label={tag} size="lg" />
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
    </span>
  );
}
