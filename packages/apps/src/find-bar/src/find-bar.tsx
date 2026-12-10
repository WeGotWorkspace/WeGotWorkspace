// A floating find (and replace) card: a heading to drag it by, the search row with its count and
// previous / next / close, a Replace row that folds away, and an Options menu. It knows nothing
// of what is searched: every label, the count, the options and the callbacks come in as props,
// so a spreadsheet, a document or a list can each put its own search behind it.
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, ChevronUp, X } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { useDraggableCard } from "@/lib/ui-drag/use-draggable-card";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import "@/ui/field-label-row.css";
import "@/find-bar/src/find-bar.css";

/** Which field takes the cursor, and a counter that changes each time the card is asked for. */
export type FindBarFocus = { n: number; target: "find" | "replace" };

export type FindBarProps = {
  /** The card's name and heading. */
  title: string;
  /** Placement and size come from the host (`className`); the card has none of its own. */
  className?: string;
  testId?: string;
  focus: FindBarFocus;
  onClose: () => void;
  closeLabel: string;
  find: {
    value: string;
    onChange: (value: string) => void;
    label: string;
    placeholder?: string;
    /** Shown inside the field, e.g. "2 / 7". */
    count: string;
    invalid?: boolean;
    /** Said on hover over the field (what the count leaves out). */
    tip?: string;
  };
  nav: {
    previousLabel: string;
    nextLabel: string;
    onPrevious: () => void;
    onNext: () => void;
    disabled: boolean;
  };
  /** Left out: no Replace at all (read-only, or a search-only host). */
  replace?: {
    open: boolean;
    onToggle: () => void;
    showLabel: string;
    hideLabel: string;
    value: string;
    onChange: (value: string) => void;
    label: string;
    placeholder?: string;
    oneLabel: string;
    allLabel: string;
    /** The longer name of the "all" button for assistive tech. */
    allAriaLabel?: string;
    onReplaceOne: () => void;
    onReplaceAll: () => void;
    disabled: boolean;
  };
  options?: {
    label: string;
    /** How many are on: shown after the label. */
    activeCount: number;
    items: DropdownMenuEntry[];
  };
};

export function FindBar({
  title,
  className,
  testId,
  focus,
  onClose,
  closeLabel,
  find,
  nav,
  replace,
  options,
}: FindBarProps) {
  const findRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const card = useDraggableCard();
  const replaceOpen = Boolean(replace?.open);
  useEffect(() => {
    // The replace field is only there once the row is open: after this render.
    const field = focus.target === "replace" && replaceOpen ? replaceRef : findRef;
    field.current?.focus();
    field.current?.select();
    // Each ask for the card (focus.n) puts the cursor in a field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus.n]);

  const onKeyDown = (event: KeyboardEvent, enter: () => void) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      enter();
    }
  };
  return (
    <div
      ref={card.ref}
      style={card.style}
      className={cn("find-bar floating-toolbar", className)}
      role="region"
      aria-labelledby={titleId}
      data-testid={testId}
    >
      <div className="find-bar__head">
        {/* The section label of the sidebars: one look for a heading in the suite. */}
        <h2 id={titleId} className="field-label-row__label find-bar__title" {...card.handleProps}>
          {title}
        </h2>
        <IconButton label={closeLabel} icon={<X />} size="sm" variant="outline" onClick={onClose} />
      </div>
      <div className="find-bar__row">
        {replace ? (
          <IconButton
            label={replace.open ? replace.hideLabel : replace.showLabel}
            icon={replace.open ? <ChevronDown /> : <ChevronRight />}
            size="sm"
            variant="outline"
            aria-expanded={replace.open}
            onClick={replace.onToggle}
          />
        ) : null}
        <div
          className={cn("find-bar__field", find.count && "find-bar__field--counted")}
          title={find.tip || undefined}
        >
          <Input
            ref={findRef}
            size="sm"
            aria-label={find.label}
            aria-invalid={find.invalid}
            placeholder={find.placeholder}
            value={find.value}
            onChange={(event) => find.onChange(event.target.value)}
            onKeyDown={(event) => onKeyDown(event, event.shiftKey ? nav.onPrevious : nav.onNext)}
            {...NO_AUTOFILL}
          />
          <span className="find-bar__count" role="status" aria-live="polite">
            {find.count}
          </span>
        </div>
        <IconButton
          label={nav.previousLabel}
          icon={<ChevronUp />}
          size="sm"
          variant="outline"
          disabled={nav.disabled}
          onClick={nav.onPrevious}
        />
        <IconButton
          label={nav.nextLabel}
          icon={<ChevronDown />}
          size="sm"
          variant="outline"
          disabled={nav.disabled}
          onClick={nav.onNext}
        />
      </div>
      {replace?.open ? (
        <div className="find-bar__row">
          <Input
            ref={replaceRef}
            size="sm"
            className="find-bar__field"
            aria-label={replace.label}
            placeholder={replace.placeholder}
            value={replace.value}
            onChange={(event) => replace.onChange(event.target.value)}
            onKeyDown={(event) => onKeyDown(event, replace.onReplaceOne)}
            {...NO_AUTOFILL}
          />
          <Button
            label={replace.oneLabel}
            size="sm"
            variant="outline"
            disabled={replace.disabled}
            onClick={replace.onReplaceOne}
          />
          <Button
            label={replace.allLabel}
            aria-label={replace.allAriaLabel}
            size="sm"
            variant="outline"
            disabled={replace.disabled}
            onClick={replace.onReplaceAll}
          />
        </div>
      ) : null}
      {options ? (
        <div className="find-bar__row">
          <DropdownMenu
            align="start"
            sideOffset={4}
            items={options.items}
            trigger={
              <Button
                label={
                  options.activeCount > 0
                    ? `${options.label} (${options.activeCount})`
                    : options.label
                }
                trailingIcon={<ChevronDown />}
                size="sm"
                variant="outline"
                className="find-bar__options"
              />
            }
          />
        </div>
      ) : null}
    </div>
  );
}
