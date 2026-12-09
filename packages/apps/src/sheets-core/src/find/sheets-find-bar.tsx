// #2653: the find bar: a compact floating card in the top corner of the sheet, built from the
// suite's Input, Button and checkable dropdown (the filter menu's). Find on top with the count in
// the field, Replace under it, Options in a menu. Replace is always there (not for view rights);
// ⌘⇧H / Ctrl+H puts the cursor in it.
import { useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, CornerDownLeft, X } from "lucide-react";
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
  useEffect(() => {
    if (!find.open) return;
    const field = focus.target === "replace" && !find.readOnly ? replaceRef : findRef;
    field.current?.focus();
    field.current?.select();
    // Each ask for the bar (focus.n) puts the cursor in a field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find.open, focus.n]);
  if (!find.open) return null;

  const { query, matches, hiddenCount } = find;
  const problems = { invalid: labels.findInvalid, risky: labels.findRisky };
  const count =
    query === ""
      ? ""
      : find.problem === "invalid" || find.problem === "risky"
        ? problems[find.problem]
        : matches.length === 0
          ? labels.findNoMatches
          : labels.findCount(find.position, matches.length);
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
  const note = [
    find.note,
    find.problem === "stopped" ? labels.findStopped : "",
    hiddenCount > 0 ? `${labels.findHidden(hiddenCount)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className="sheets-find floating-toolbar"
      role="search"
      aria-label={labels.findRegion}
      data-testid="sheets-find"
    >
      <div className="sheets-find__row">
        <div className="sheets-find__field">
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
        <IconButton
          label={labels.findClose}
          icon={<X />}
          size="sm"
          variant="ghost"
          onClick={onClose}
        />
      </div>
      {find.readOnly ? null : (
        <div className="sheets-find__row">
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
      )}
      <div className="sheets-find__row sheets-find__row--options">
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
        <span className="sheets-find__hint" aria-hidden>
          <CornerDownLeft className="size-3.5" /> {labels.findNextHint}
        </span>
      </div>
      {note ? (
        <p className="sheets-find__note" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}
