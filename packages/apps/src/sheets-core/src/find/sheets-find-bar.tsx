// #2653: the find bar: a compact floating card in the top corner of the sheet, built from the
// suite's Input, Button and checkable dropdown (the filter menu's). A heading to drag it by, Find
// with the count in the field, Replace folded away until asked for (chevron, ⌘⇧H / Ctrl+H, the
// ⋮ menu), Options in a menu. Results are toasts, not text in the card.
import { useEffect, useId, useRef } from "react";
import { ChevronDown, ChevronRight, ChevronUp, X } from "lucide-react";
import { useDraggableCard } from "@/lib/ui-drag/use-draggable-card";
import { Button, IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import type { FindOptions } from "./find";
import type { SheetsFind } from "./use-sheets-find";
import "./sheets-find-bar.css";

type OptionKey = keyof FindOptions;

/** Which field takes the cursor, and a counter that changes each time the bar is asked for. */
export type FindFocus = { n: number; target: "find" | "replace" };

export function SheetsFindBar({
  find,
  labels,
  focus,
  onClose,
}: {
  find: SheetsFind;
  labels: SheetsLabels;
  focus: FindFocus;
  onClose: () => void;
}) {
  const findRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const card = useDraggableCard();
  useEffect(() => {
    if (!find.open) return;
    // The replace field is only there once the row is open: after this render.
    const field = focus.target === "replace" && find.replaceOpen ? replaceRef : findRef;
    field.current?.focus();
    field.current?.select();
    // Each ask for the bar (focus.n) puts the cursor in a field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find.open, focus.n]);
  if (!find.open) return null;

  const { query, matches, hiddenCount } = find;
  const problems = { invalid: labels.findInvalid, risky: labels.findRisky };
  const base =
    query === ""
      ? ""
      : find.problem === "invalid" || find.problem === "risky"
        ? problems[find.problem]
        : matches.length === 0
          ? labels.findNoMatches
          : labels.findCount(find.position, matches.length);
  // A search that ran out of time shows "3+"; what is left out is told on hover.
  const count = find.problem === "stopped" ? `${base}+` : base;
  const tip = [
    find.problem === "stopped" ? labels.findStopped : "",
    hiddenCount > 0 ? `${labels.findHidden(hiddenCount)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const options: [OptionKey, string][] = [
    ["matchCase", labels.findMatchCase],
    ["wholeCell", labels.findWholeCell],
    ["formulas", labels.findFormulas],
    ["allSheets", labels.findAllSheets],
    ["regex", labels.findRegex],
  ];
  const active = options.filter(([key]) => find.options[key]).length;
  const items: DropdownMenuEntry[] = options.map(([key, label]) => ({
    id: key,
    label,
    checked: find.options[key],
    keepOpen: true,
    onClick: () => find.change({ [key]: !find.options[key] }),
  }));
  const onKeyDown = (event: React.KeyboardEvent, enter: () => void) => {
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
      className="sheets-find floating-toolbar"
      role="region"
      aria-labelledby={titleId}
      data-testid="sheets-find"
    >
      <div className="sheets-find__head">
        <h2 id={titleId} className="sheets-find__title" {...card.handleProps}>
          {labels.findTitle}
        </h2>
        <IconButton
          label={labels.findClose}
          icon={<X />}
          size="sm"
          variant="ghost"
          onClick={onClose}
        />
      </div>
      <div className="sheets-find__row">
        {find.readOnly ? null : (
          <IconButton
            label={find.replaceOpen ? labels.findHideReplace : labels.findShowReplace}
            icon={find.replaceOpen ? <ChevronDown /> : <ChevronRight />}
            size="sm"
            variant="ghost"
            aria-expanded={find.replaceOpen}
            onClick={() => find.setReplaceOpen(!find.replaceOpen)}
          />
        )}
        <div className="sheets-find__field" title={tip || undefined}>
          <Input
            ref={findRef}
            size="sm"
            aria-label={labels.findField}
            aria-invalid={find.problem === "invalid" || find.problem === "risky"}
            placeholder={labels.findPlaceholder}
            value={query}
            onChange={(event) => find.setQuery(event.target.value)}
            onKeyDown={(event) => onKeyDown(event, event.shiftKey ? find.previous : find.next)}
            {...NO_AUTOFILL}
          />
          <span className="sheets-find__count" role="status" aria-live="polite">
            {count}
          </span>
        </div>
        <IconButton
          label={labels.findPrevious}
          icon={<ChevronUp />}
          size="sm"
          variant="ghost"
          disabled={matches.length === 0}
          onClick={find.previous}
        />
        <IconButton
          label={labels.findNext}
          icon={<ChevronDown />}
          size="sm"
          variant="ghost"
          disabled={matches.length === 0}
          onClick={find.next}
        />
      </div>
      {find.replaceOpen ? (
        <div className="sheets-find__row sheets-find__row--replace">
          <Input
            ref={replaceRef}
            size="sm"
            className="sheets-find__field"
            aria-label={labels.replaceField}
            placeholder={labels.replacePlaceholder}
            value={find.replacement}
            onChange={(event) => find.setReplacement(event.target.value)}
            onKeyDown={(event) => onKeyDown(event, find.replaceOne)}
            {...NO_AUTOFILL}
          />
          <Button
            label={labels.replaceOne}
            size="sm"
            variant="ghost"
            disabled={matches.length === 0}
            onClick={find.replaceOne}
          />
          <Button
            label={labels.replaceAllShort}
            aria-label={labels.replaceAll}
            size="sm"
            variant="ghost"
            disabled={matches.length === 0}
            onClick={find.replaceAll}
          />
        </div>
      ) : null}
      <div className="sheets-find__row">
        <DropdownMenu
          align="start"
          sideOffset={4}
          items={items}
          trigger={
            <Button
              label={active > 0 ? `${labels.findOptions} · ${active}` : labels.findOptions}
              trailingIcon={<ChevronDown />}
              size="sm"
              variant="ghost"
              className="sheets-find__options"
            />
          }
        />
      </div>
    </div>
  );
}
