import { useRef, type CSSProperties, type ReactNode } from "react";
import { Archive } from "lucide-react";
import {
  SwipeableListItem,
  SwipeAction as SwipeActionPrimitive,
  TrailingActions,
  LeadingActions,
} from "react-swipeable-list";
// The swipe layout (actions hidden behind the row) lives in this file. Import it where the
// rows render, so any app that shows them gets it on a cold start (#2195).
import "react-swipeable-list/dist/styles.css";
import {
  useCancelDelegatedPress,
  useListItemEventDelegation,
} from "@/list-item/src/list-item-delegation";
import {
  useHasListSelectionStore,
  useListItemHighlight,
} from "@/list-item/src/list-item-selection";
import {
  LIST_ITEM_LONG_PRESS_DELAY_MS,
  touchMovedPastSlop,
  touchStartPoint,
  type TouchStartPoint,
} from "@/list-item/src/use-delegated-list-item-events";
import { installKeyboardFocusModality } from "@/ui/keyboard-focus";
import "./list-item.css";

// The focus ring is keyboard-only: a Cmd/Shift-click (multi-select) counts as
// keyboard for `:focus-visible`, so the ring also checks the last real input.
installKeyboardFocusModality();

export type SwipeAction = {
  icon: React.ReactNode;
  /** Icon and label colour (no fill): ink, or the error red for `danger`. */
  tone?: "accent" | "danger";
  onActivate: () => void;
  label?: string;
  destructive?: boolean;
};

type ListItemTheme = {
  baseBackground: string;
  selectedBackground: string;
  borderColor: string;
  accentColor: string;
  titleColor: string;
  mutedColor: string;
  bodyColor: string;
};

type ListItemMetaPosition = "above" | "below";

type ListItemProps = {
  id: string;
  /**
   * Stable entity id. `react-swipeable-list` clones rows with `id="listItem-${index}"`,
   * which would otherwise become `data-list-item-id` and break selection.
   */
  itemId?: string;
  title: string;
  /** Meta line (folder, notebook, company, etc.). May include a leading icon. */
  subtitle: ReactNode;
  /**
   * `below` (Notes, Contacts): title with the date top right, an optional two-line
   * preview (`text`), then one quiet line `subtitle · icons`.
   * `above` (Mail-style): subtitle, icons and date in a header row over the title.
   */
  metaPosition?: ListItemMetaPosition;
  date: string;
  /** A second line right under the date, e.g. an event's end (`below` only). */
  dateBelow?: string;
  /** Marks right before the date in the top-right corner, e.g. a star (`below` only). */
  dateLeading?: ReactNode;
  icons?: ReactNode[];
  /** Secondary body line (excerpt, tags row, etc.). Omitted when empty and a title is present, unless `showEmptyText` is set. */
  text?: ReactNode;
  /** Keep the body line when `text` is empty, using `emptyText` as the placeholder (`above` only). */
  showEmptyText?: boolean;
  /**
   * The quiet foot line of an `above` row, as `below` rows show their subtitle: where the
   * item lives (a mailbox's dot and name in a mixed Mail list).
   */
  footer?: ReactNode;
  isActive: boolean;
  isSelected: boolean;
  selectionMode: boolean;
  isTouch: boolean;
  isDragging: boolean;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  onLongPress?: () => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  swipeLeftAction?: SwipeAction;
  swipeRightAction?: SwipeAction;
  emptyTitle?: string;
  emptyText?: string;
  theme?: Partial<ListItemTheme>;
  /** Optional leading slot (e.g. avatar) rendered inside the row highlight area. */
  leading?: React.ReactNode;
  /**
   * An interactive control at the row start, e.g. a task's complete checkbox. It sits
   * beside the row button (no control inside a button) over a reserved leading slot,
   * and moves with the row when it swipes. Stop its clicks from reaching the row.
   */
  leadingControl?: React.ReactNode;
  /**
   * Roving focus (Drive's rows, a windowed list): `true` for the one row Tab reaches,
   * `false` for the rest. The row then is the list's focus target, so ↑/↓ move focus
   * with the selection. Left out, every row is a Tab stop, as before.
   */
  tabStop?: boolean;
};

const defaultTheme: ListItemTheme = {
  baseBackground: "transparent",
  selectedBackground:
    "var(--sidebar-item-selected-background, var(--workspace-selected-background))",
  borderColor: "color-mix(in oklab, var(--workspace-foreground) 10%, transparent)",
  accentColor: "var(--color-emerald)",
  titleColor: "var(--workspace-foreground)",
  mutedColor: "color-mix(in oklab, var(--workspace-foreground) 65%, transparent)",
  bodyColor: "color-mix(in oklab, var(--workspace-foreground) 60%, transparent)",
};

const DESTRUCTIVE_CALLBACK_DELAY_MS = 380;

function themeToCssVars(theme: Partial<ListItemTheme>): CSSProperties {
  const vars: Record<string, string> = {};
  if (theme.baseBackground) vars["--list-item-base-bg"] = theme.baseBackground;
  if (theme.selectedBackground) vars["--list-item-selected-bg"] = theme.selectedBackground;
  if (theme.borderColor) vars["--list-item-border-color"] = theme.borderColor;
  if (theme.accentColor) vars["--list-item-accent-color"] = theme.accentColor;
  if (theme.titleColor) vars["--list-item-title-color"] = theme.titleColor;
  if (theme.mutedColor) vars["--list-item-muted-color"] = theme.mutedColor;
  if (theme.bodyColor) vars["--list-item-body-color"] = theme.bodyColor;
  return vars as CSSProperties;
}

export function ListItem({
  id,
  itemId,
  title,
  subtitle,
  metaPosition = "above",
  date,
  dateBelow,
  dateLeading,
  icons = [],
  text,
  footer,
  showEmptyText = false,
  isActive,
  isSelected,
  selectionMode,
  isTouch,
  isDragging,
  onClick,
  onDoubleClick,
  onLongPress,
  onDragStart,
  onDragEnd,
  swipeLeftAction,
  swipeRightAction,
  emptyTitle = "Untitled",
  emptyText = "Empty item",
  theme,
  leading,
  leadingControl,
  tabStop,
}: ListItemProps) {
  const entityId = itemId ?? id;
  const leadingSlot =
    leading ??
    (leadingControl ? <span aria-hidden className="list-item__leading-control-slot" /> : null);
  const delegated = useListItemEventDelegation();
  const cancelDelegatedPress = useCancelDelegatedPress();
  const hasSelectionStore = useHasListSelectionStore();
  const highlight = useListItemHighlight(entityId, { isActive, isSelected });
  const palette = { ...defaultTheme, ...theme };
  const themeVars = theme ? themeToCssVars(palette) : undefined;
  // The calm `below` layout has no placeholder body: an untitled row already reads as empty.
  const bodyContent =
    text || (metaPosition === "above" && (showEmptyText || !title) ? emptyText : null);
  const bodyIsPlaceholder = !text && bodyContent != null;
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);
  const longPressBlockedBySwipeRef = useRef(false);
  const touchStartRef = useRef<TouchStartPoint | null>(null);

  const startLongPress = (e: React.TouchEvent<HTMLButtonElement>) => {
    touchStartRef.current = touchStartPoint(e.touches);
    longPressBlockedBySwipeRef.current = false;
    longPressFired.current = false;
    longPressTimer.current = setTimeout(() => {
      if (longPressBlockedBySwipeRef.current) return;
      longPressFired.current = true;
      onLongPress?.();
      if ("vibrate" in navigator) navigator.vibrate?.(15);
    }, LIST_ITEM_LONG_PRESS_DELAY_MS);
  };

  const cancelLongPress = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLButtonElement>) => {
    if (touchMovedPastSlop(touchStartRef.current, e.touches)) cancelLongPress();
  };

  const resetTouchIntent = () => {
    cancelLongPress();
    touchStartRef.current = null;
  };

  const button = (
    <button
      type="button"
      data-list-item-id={entityId}
      {...(tabStop === undefined ? {} : { "data-list-item-focus": "", tabIndex: tabStop ? 0 : -1 })}
      data-active={highlight.isActive ? "true" : "false"}
      data-selected={highlight.isSelected ? "true" : "false"}
      {...(hasSelectionStore ? {} : { "data-selection-mode": selectionMode ? "true" : "false" })}
      data-dragging={isDragging ? "true" : "false"}
      data-date-below={metaPosition === "below" && date && dateBelow ? "true" : undefined}
      onClick={
        delegated
          ? undefined
          : (e) => {
              if (longPressFired.current || longPressBlockedBySwipeRef.current) {
                e.preventDefault();
                return;
              }
              onClick?.(e);
            }
      }
      onDoubleClick={delegated ? undefined : onDoubleClick}
      onMouseDown={
        delegated
          ? undefined
          : (e) => {
              if (e.shiftKey) e.preventDefault();
            }
      }
      onTouchStart={!delegated && isTouch ? startLongPress : undefined}
      onTouchEnd={!delegated ? resetTouchIntent : undefined}
      onTouchCancel={!delegated ? resetTouchIntent : undefined}
      onTouchMove={!delegated ? handleTouchMove : undefined}
      onContextMenu={
        delegated
          ? undefined
          : (e) => {
              if (isTouch) e.preventDefault();
            }
      }
      draggable={!isTouch}
      onDragStart={
        delegated
          ? undefined
          : (e) => {
              onDragStart?.();
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", entityId);
            }
      }
      onDragEnd={delegated ? undefined : onDragEnd}
      className={`list-item__button${leadingSlot ? " list-item__button--with-leading" : ""}`}
      style={themeVars}
    >
      {leadingSlot ? <span className="list-item__leading">{leadingSlot}</span> : null}

      <div className="list-item__content">
        {metaPosition === "above" ? (
          <div className="list-item__header-row">
            <span className="list-item__subtitle">{subtitle}</span>
            <span className="list-item__meta-trailing">
              {icons.map((icon, index) => (
                <span key={`${entityId}-icon-${index}`} className="list-item__icon-slot">
                  {icon}
                </span>
              ))}
              <span className="list-item__date">{date}</span>
            </span>
          </div>
        ) : null}

        {metaPosition === "below" ? (
          /* Suite list norm: title with the date top right, an optional preview, then
             one quiet meta line (where · status). */
          <>
            <div className="list-item__title-row">
              <h3 className="list-item__title" data-empty={title ? "false" : "true"}>
                {title || emptyTitle}
              </h3>
              {date || dateLeading ? (
                <span className="list-item__title-trailing">
                  {dateLeading ? (
                    <span className="list-item__date-leading">{dateLeading}</span>
                  ) : null}
                  {date ? (
                    <span className="list-item__date">
                      {date}
                      {dateBelow ? (
                        <span className="list-item__date-below">{dateBelow}</span>
                      ) : null}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>
            {bodyContent ? (
              <div className="list-item__body list-item__body--preview">{bodyContent}</div>
            ) : null}
            {subtitle || icons.length > 0 ? (
              <div className="list-item__meta">
                {subtitle ? (
                  <span className="list-item__meta-segment list-item__subtitle--below">
                    {subtitle}
                  </span>
                ) : null}
                {icons.length > 0 ? (
                  <span className="list-item__meta-trailing">
                    {icons.map((icon, index) => (
                      <span key={`${entityId}-icon-${index}`} className="list-item__icon-slot">
                        {icon}
                      </span>
                    ))}
                  </span>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <h3
              className="list-item__title list-item__title--standalone"
              data-empty={title ? "false" : "true"}
            >
              {title || emptyTitle}
            </h3>
            {bodyContent ? (
              <div className="list-item__body" data-empty={bodyIsPlaceholder ? "true" : "false"}>
                {bodyContent}
              </div>
            ) : null}
            {footer ? (
              <div className="list-item__meta">
                <span className="list-item__meta-segment list-item__subtitle--below">{footer}</span>
              </div>
            ) : null}
          </>
        )}
      </div>
    </button>
  );

  const row = leadingControl ? (
    <div className="list-item__frame">
      {button}
      <span className="list-item__leading-control">{leadingControl}</span>
    </div>
  ) : (
    button
  );

  if (!isTouch) return row;

  // react-swipeable-list calls onClick with no args after a full swipe (setTimeout).
  // Do not touch the event — reading stopPropagation throws and aborts the action.
  const leadingActions = swipeLeftAction ? (
    <LeadingActions>
      <SwipeActionPrimitive
        onClick={() => swipeLeftAction.onActivate()}
        destructive={swipeLeftAction.destructive}
      >
        <div className="list-item__swipe-action" data-tone={swipeLeftAction.tone ?? "accent"}>
          {swipeLeftAction.icon}
          {swipeLeftAction.label ?? "Action"}
        </div>
      </SwipeActionPrimitive>
    </LeadingActions>
  ) : null;

  const trailingActions = swipeRightAction ? (
    <TrailingActions>
      <SwipeActionPrimitive
        onClick={() => swipeRightAction.onActivate()}
        destructive={swipeRightAction.destructive}
      >
        <div className="list-item__swipe-action" data-tone={swipeRightAction.tone ?? "accent"}>
          {swipeRightAction.icon ?? <Archive className="size-5" />}
          {swipeRightAction.label ?? "Action"}
        </div>
      </SwipeActionPrimitive>
    </TrailingActions>
  ) : null;

  if (!leadingActions && !trailingActions) return row;

  return (
    <SwipeableListItem
      leadingActions={leadingActions ?? undefined}
      trailingActions={trailingActions ?? undefined}
      threshold={0.3}
      destructiveCallbackDelay={DESTRUCTIVE_CALLBACK_DELAY_MS}
      swipeStartThreshold={4}
      onSwipeStart={() => {
        longPressBlockedBySwipeRef.current = true;
        cancelLongPress();
        cancelDelegatedPress();
      }}
      onSwipeProgress={(progress) => {
        if (progress <= 0) return;
        longPressBlockedBySwipeRef.current = true;
        cancelLongPress();
        cancelDelegatedPress();
      }}
      onSwipeEnd={() => {
        longPressBlockedBySwipeRef.current = false;
      }}
    >
      {row}
    </SwipeableListItem>
  );
}
