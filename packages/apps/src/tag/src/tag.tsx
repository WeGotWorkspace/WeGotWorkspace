import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

import "./tag.css";

/** `md` matches the compact chip used in footers/stats; `lg` is 28px for interactive editors. */
export type TagSize = "md" | "lg";

/** Status wash: the chip in the status hue instead of the neutral wash. */
export type TagTone = "success" | "warning" | "danger" | "pending";

export type TagProps = {
  label: string;
  icon?: ReactNode;
  /**
   * A person or Team mark at the start of the chip, flush to the pill edge (a compact
   * `UserAvatar`). The chip reads as an avatar with its name, lying down. Decorative: the
   * label already names it.
   */
  avatar?: ReactNode;
  removable?: boolean;
  onRemove?: () => void;
  removeAriaLabel?: string;
  /** Visual density. Default `md` keeps footer/stat chips compact. */
  size?: TagSize;
  colors?: {
    backgroundColor?: string;
    color?: string;
  };
  className?: string;
  /** Trailing mark inside the chip (for example a presence pip beside the label). */
  end?: ReactNode;
  tone?: TagTone;
  /** Leading dot in the tone's colour (a status, like "Saved"). */
  dot?: boolean;
};

/** Identity + optional per-chip chrome for {@link TagGroup}. Strings stay valid. */
export type TagItem = {
  id: string;
  label: string;
  colors?: TagProps["colors"];
  icon?: ReactNode;
  /** When `false`, the chip stays even if the group is editable. */
  removable?: boolean;
};

export function normalizeTagItems(tags: ReadonlyArray<string | TagItem>): TagItem[] {
  return tags.map((tag) => (typeof tag === "string" ? { id: tag, label: tag } : tag));
}

export function Tag({
  label,
  icon,
  avatar,
  removable = false,
  onRemove,
  removeAriaLabel,
  size = "md",
  colors,
  className,
  end,
  tone,
  dot = false,
}: TagProps) {
  const tagStyle: CSSProperties | undefined = colors
    ? ({
        "--tag-bg":
          colors.backgroundColor ??
          "color-mix(in oklab, var(--workspace-foreground) 8%, transparent)",
        "--tag-fg": colors.color ?? "var(--workspace-foreground)",
      } as CSSProperties)
    : undefined;

  return (
    <span
      className={cn(
        "tag group",
        size === "lg" && "tag--size-lg",
        avatar && "tag--has-avatar",
        tone && `tag--tone-${tone}`,
        className,
      )}
      style={tagStyle}
    >
      {dot ? <span className="tag__dot" aria-hidden /> : null}
      {avatar ? (
        <span className="tag__avatar" aria-hidden>
          {avatar}
        </span>
      ) : null}
      {icon ? <span className="tag__icon">{icon}</span> : null}
      <span className="tag__label truncate">{label}</span>
      {end}
      {removable && onRemove ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onRemove();
              }}
              aria-label={removeAriaLabel ?? `Remove ${label}`}
              className="tag__remove"
            >
              <X />
            </button>
          </TooltipTrigger>
          <TooltipContent>{removeAriaLabel ?? `Remove ${label}`}</TooltipContent>
        </Tooltip>
      ) : null}
    </span>
  );
}

export type TagGroupProps = {
  tags: Array<string | TagItem>;
  /** When `false`, tags are removable and an add control is shown when `onAddTag` is set. */
  readonly?: boolean;
  /**
   * Existing tags offered as autocomplete suggestions when adding.
   * Already-applied tags are excluded automatically.
   */
  suggestions?: Array<string | TagItem>;
  /**
   * When `true` (default), typing a new string offers “Create …”.
   * Contacts sets this from `canCreateGroup`; Notes keeps the default.
   */
  allowCreate?: boolean;
  /** Called with an existing item `id`, or a newly typed label when creating. */
  onAddTag?: (idOrLabel: string) => void;
  /**
   * When set, a newly typed label must pass before it can be created.
   * Existing suggestions stay selectable.
   */
  acceptTag?: (value: string) => boolean;
  /** Shown under the input when a newly typed label fails `acceptTag`. */
  rejectHint?: string;
  /** Called with the item `id` (label when tags are strings). */
  onRemoveTag?: (id: string) => void;
  addPlaceholder?: string;
  addAriaLabel?: string;
  /** Override the default `Remove tag {label}` name on chip dismiss. */
  removeAriaLabelFor?: (label: string) => string;
  /** Chip icon when an item does not supply its own. Default: none (text-only chips). */
  tagIcon?: ReactNode;
  /** Density for chips + add control. Default `md` keeps compact call sites unchanged. */
  size?: TagSize;
  tagColors?: TagProps["colors"];
  /**
   * Keep the chips in the order given instead of A–Z (default A–Z, the suite norm). For an
   * editor that should show a tag just added at the end.
   */
  keepChipOrder?: boolean;
  /**
   * The add field is always there and focused, never collapsing back to "Add tag" (an editor
   * opened to add, such as a list row's popover, which closes as a whole instead).
   */
  keepAdding?: boolean;
  className?: string;
  style?: CSSProperties;
};

type TagSuggestion = {
  id: string;
  itemId: string;
  label: string;
  create: boolean;
};

function buildTagSuggestions(
  query: string,
  suggestions: TagItem[],
  appliedIds: ReadonlySet<string>,
  appliedLabels: ReadonlySet<string>,
  allowCreate: boolean,
  acceptTag?: (value: string) => boolean,
): TagSuggestion[] {
  const trimmed = query.trim();
  const q = trimmed.toLowerCase();
  // Nothing typed yet: no list. Suggestions start at the first character.
  if (!q) return [];
  const filtered = suggestions
    .filter((item) => !appliedIds.has(item.id))
    .filter((item) => item.label.toLowerCase().includes(q))
    .map((item) => ({
      id: `existing:${item.id}`,
      itemId: item.id,
      label: item.label,
      create: false,
    }));

  const exactMatch = suggestions.some((item) => item.label.toLowerCase() === q);
  const canCreate =
    allowCreate &&
    !!trimmed &&
    !exactMatch &&
    !appliedIds.has(trimmed) &&
    !appliedLabels.has(q) &&
    (acceptTag?.(trimmed) ?? true);
  if (canCreate) {
    filtered.push({ id: `create:${trimmed}`, itemId: trimmed, label: trimmed, create: true });
  }
  return filtered;
}

/** A–Z by label, case- and accent-insensitive (chips and suggestions alike). */
const tagLabelCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
function sortTagItems(items: TagItem[]): TagItem[] {
  return [...items].sort((a, b) => tagLabelCollator.compare(a.label, b.label));
}

function TagAddField({
  suggestions,
  appliedTags,
  allowCreate,
  acceptTag,
  rejectHint,
  placeholder,
  ariaLabel,
  onConfirm,
  onCancel,
  openedByKeyboard,
}: {
  suggestions: TagItem[];
  appliedTags: TagItem[];
  allowCreate: boolean;
  acceptTag?: (value: string) => boolean;
  rejectHint?: string;
  placeholder: string;
  ariaLabel: string;
  onConfirm: (idOrLabel: string) => void;
  onCancel: () => void;
  /** Opened from the keyboard: the field shows the focus ring (mouse opens it quietly). */
  openedByKeyboard: boolean;
}) {
  const listId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const ignoreBlurRef = useRef(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const appliedIds = new Set(appliedTags.map((item) => item.id));
  const appliedLabels = new Set(appliedTags.map((item) => item.label.toLowerCase()));
  const options = buildTagSuggestions(
    query,
    suggestions,
    appliedIds,
    appliedLabels,
    allowCreate,
    acceptTag,
  );
  const trimmedQuery = query.trim();
  const rejected =
    acceptTag != null &&
    trimmedQuery !== "" &&
    !acceptTag(trimmedQuery) &&
    !suggestions.some((item) => item.id === trimmedQuery);
  const showList = options.length > 0;
  const showHint = rejected && !!rejectHint;
  const activeOption = options[highlight] ?? null;

  useEffect(() => {
    inputRef.current?.focus();
    // Clear after the commit turn so a blur caused by the add itself does not
    // dismiss the field, while a later click-away still does.
    const timer = window.setTimeout(() => {
      ignoreBlurRef.current = false;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [focusTick]);

  useEffect(() => {
    setHighlight(0);
  }, [query]);

  const commit = (idOrLabel: string) => {
    const value = idOrLabel.trim();
    if (!value || appliedIds.has(value) || appliedLabels.has(value.toLowerCase())) {
      onCancel();
      return;
    }
    const existing = suggestions.some((item) => item.id === value);
    if (!existing && acceptTag && !acceptTag(value)) {
      return;
    }
    onConfirm(value);
    setQuery("");
    // A successful add must not dismiss the field. Ignore the blur that the
    // re-render can emit, then put the caret back for the next tag.
    ignoreBlurRef.current = true;
    setFocusTick((tick) => tick + 1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (options.length === 0) return;
      setHighlight((index) => (index + 1) % options.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length === 0) return;
      setHighlight((index) => (index - 1 + options.length) % options.length);
      return;
    }
    // Tab confirms what is typed, like Enter, and keeps the caret for the next tag; with an
    // empty field it moves on as usual. The suggestions are never tab stops.
    if (event.key === "Tab" && !event.shiftKey && query.trim()) {
      event.preventDefault();
      if (activeOption) commit(activeOption.itemId);
      else if (allowCreate) commit(query.trim());
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (activeOption) {
        commit(activeOption.itemId);
        return;
      }
      const trimmed = query.trim();
      if (trimmed && allowCreate) commit(trimmed);
      else onCancel();
    }
  };

  return (
    <div className="tag-group__add">
      <input
        ref={inputRef}
        type="text"
        className={cn("tag-group__input", openedByKeyboard && "tag-group__input--keyboard")}
        value={query}
        placeholder={placeholder}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={rejected || undefined}
        aria-describedby={rejected && rejectHint ? hintId : undefined}
        aria-activedescendant={activeOption ? `${listId}-${activeOption.id}` : undefined}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (ignoreBlurRef.current) {
            inputRef.current?.focus();
            return;
          }
          if (!query.trim()) onCancel();
        }}
      />
      {/* Hint and suggestions float below the field (frosted), so typing never
          shifts the tags around it. */}
      {showList || showHint ? (
        <div className="tag-group__popover">
          {showHint ? (
            <p id={hintId} className="tag-group__hint">
              {rejectHint}
            </p>
          ) : null}
          {showList ? (
            <ul
              id={listId}
              className="tag-group__suggestions"
              role="listbox"
              aria-label={ariaLabel}
            >
              {options.map((option, index) => {
                const active = index === highlight;
                return (
                  <li key={option.id} role="presentation">
                    <button
                      type="button"
                      id={`${listId}-${option.id}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={active}
                      className={cn(
                        "tag-group__suggestion",
                        active && "tag-group__suggestion--active",
                      )}
                      onMouseDown={(event) => {
                        // Keep focus until commit; avoid blur-cancel racing the click.
                        event.preventDefault();
                        commit(option.itemId);
                      }}
                      onMouseEnter={() => setHighlight(index)}
                    >
                      {option.create ? `Create “${option.label}”` : option.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function TagGroup({
  tags,
  readonly = true,
  suggestions = [],
  allowCreate = true,
  acceptTag,
  rejectHint,
  onAddTag,
  onRemoveTag,
  addPlaceholder = "Add tag…",
  addAriaLabel = "Add tag",
  removeAriaLabelFor,
  tagIcon,
  size = "md",
  tagColors,
  keepChipOrder = false,
  keepAdding = false,
  className,
  style,
}: TagGroupProps) {
  const [adding, setAdding] = useState(keepAdding);
  const [openedByKeyboard, setOpenedByKeyboard] = useState(false);
  const canAdd = !readonly && !!onAddTag;
  // Suite norm: chips and suggestions read A–Z, whatever order the caller keeps.
  const items = keepChipOrder ? normalizeTagItems(tags) : sortTagItems(normalizeTagItems(tags));
  const suggestionItems = sortTagItems(normalizeTagItems(suggestions));
  // Suite norm: plain text chips, no tag glyph unless a caller asks for one.
  const defaultIcon = tagIcon;

  const closeAdd = () => setAdding(false);

  return (
    <div
      className={cn("tag-group", size === "lg" && "tag-group--size-lg", className)}
      style={style}
    >
      {items.map((item) => {
        const removable = !readonly && item.removable !== false && !!onRemoveTag;
        return (
          <Tag
            key={item.id}
            label={item.label}
            icon={item.icon ?? defaultIcon}
            size={size}
            colors={item.colors ?? tagColors}
            removable={removable}
            onRemove={removable ? () => onRemoveTag(item.id) : undefined}
            removeAriaLabel={removeAriaLabelFor?.(item.label) ?? `Remove tag ${item.label}`}
          />
        );
      })}
      {/* Add sits after the chips, so the row reads tags first. */}
      {canAdd && adding ? (
        <TagAddField
          suggestions={suggestionItems}
          appliedTags={items}
          allowCreate={allowCreate}
          acceptTag={acceptTag}
          rejectHint={rejectHint}
          placeholder={addPlaceholder}
          ariaLabel={addAriaLabel}
          onConfirm={(idOrLabel) => {
            onAddTag(idOrLabel);
          }}
          onCancel={keepAdding ? () => undefined : closeAdd}
          openedByKeyboard={openedByKeyboard}
        />
      ) : null}
      {canAdd && !adding ? (
        <button
          type="button"
          className="tag-group__add-button"
          aria-label={addAriaLabel}
          onClick={(event) => {
            // `detail` is 0 for Enter / Space, the click count for a pointer.
            setOpenedByKeyboard(event.detail === 0);
            setAdding(true);
          }}
        >
          <span>{addAriaLabel}</span>
        </button>
      ) : null}
    </div>
  );
}
