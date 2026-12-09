// #2653: the find bar: a floating panel in the top corner of the sheet, built from the suite's
// Input, Checkbox and buttons. Find on top; Replace joins it with the chevron or ⌘⇧H / Ctrl+H.
import { useEffect, useId, useRef } from "react";
import { ChevronDown, ChevronRight, ChevronUp, X } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { Checkbox } from "@/ui/checkbox";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import type { FindOptions } from "./find";
import type { SheetsFind } from "./use-sheets-find";
import "./sheets-find-bar.css";

type OptionKey = keyof FindOptions;

export function SheetsFindBar({
  find,
  labels,
  focusToken,
  onClose,
}: {
  find: SheetsFind;
  labels: SheetsLabels;
  /** Bumped each time Find is asked for again: the search field takes focus and its text. */
  focusToken: number;
  onClose: () => void;
}) {
  const findRef = useRef<HTMLInputElement>(null);
  const idPrefix = useId();
  useEffect(() => {
    if (find.open) {
      findRef.current?.focus();
      findRef.current?.select();
    }
    // Each ask for the bar (focusToken) puts the cursor in the search field.
  }, [find.open, focusToken]);
  if (!find.open) return null;

  const { query, matches, hiddenCount } = find;
  const problem = { invalid: labels.findInvalid, risky: labels.findRisky, stopped: "" };
  const status =
    query === ""
      ? ""
      : find.problem && find.problem !== "stopped"
        ? problem[find.problem]
        : matches.length === 0
          ? labels.findNoMatches
          : labels.findCount(find.position, matches.length);
  const options: [OptionKey, string][] = [
    ["matchCase", labels.findMatchCase],
    ["wholeCell", labels.findWholeCell],
    ["regex", labels.findRegex],
    ["formulas", labels.findFormulas],
    ["allSheets", labels.findAllSheets],
  ];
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
      className="sheets-find floating-toolbar"
      role="search"
      aria-label={labels.findRegion}
      data-testid="sheets-find"
    >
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
        <Input
          ref={findRef}
          size="sm"
          className="sheets-find__field"
          aria-label={labels.findField}
          aria-invalid={find.problem === "invalid" || find.problem === "risky"}
          placeholder={labels.findPlaceholder}
          value={query}
          onChange={(event) => find.setQuery(event.target.value)}
          onKeyDown={(event) => onKeyDown(event, event.shiftKey ? find.previous : find.next)}
          {...NO_AUTOFILL}
        />
        <span className="sheets-find__count" role="status" aria-live="polite">
          {status}
        </span>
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
      {find.replaceOpen ? (
        <div className="sheets-find__row sheets-find__row--replace">
          <Input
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
            variant="outline"
            disabled={matches.length === 0}
            onClick={find.replaceOne}
          />
          <Button
            label={labels.replaceAll}
            size="sm"
            variant="outline"
            disabled={matches.length === 0}
            onClick={find.replaceAll}
          />
        </div>
      ) : null}
      <div className="sheets-find__options">
        {options.map(([key, label]) => (
          <label key={key} className="sheets-find__option" htmlFor={`${idPrefix}-${key}`}>
            <Checkbox
              id={`${idPrefix}-${key}`}
              size="sm"
              checked={find.options[key]}
              onCheckedChange={(on) => find.change({ [key]: on === true })}
            />
            {label}
          </label>
        ))}
      </div>
      {hiddenCount > 0 || find.note || find.problem === "stopped" ? (
        <p className="sheets-find__note" role="status">
          {[
            find.note,
            find.problem === "stopped" ? labels.findStopped : "",
            hiddenCount > 0 ? `${labels.findHidden(hiddenCount)}.` : "",
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      ) : null}
    </div>
  );
}
