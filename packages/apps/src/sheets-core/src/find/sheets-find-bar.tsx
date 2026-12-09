// #2653: the find bar of a sheet: the suite's shared FindBar card with this search behind it.
// Results are toasts, not text in the card; what the count leaves out is told on hover.
import { FindBar, type FindBarFocus } from "@/find-bar/src/find-bar";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import type { FindOptions } from "./find";
import type { SheetsFind } from "./use-sheets-find";
import "./sheets-find-bar.css";

export type FindFocus = FindBarFocus;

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
  if (!find.open) return null;
  const { query, matches, hiddenCount } = find;
  const bad = find.problem === "invalid" || find.problem === "risky";
  const base =
    query === ""
      ? ""
      : find.problem === "invalid"
        ? labels.findInvalid
        : find.problem === "risky"
          ? labels.findRisky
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
  const keys: [keyof FindOptions, string][] = [
    ["matchCase", labels.findMatchCase],
    ["wholeCell", labels.findWholeCell],
    ["formulas", labels.findFormulas],
    ["allSheets", labels.findAllSheets],
    ["regex", labels.findRegex],
  ];
  const items: DropdownMenuEntry[] = keys.map(([key, label]) => ({
    id: key,
    label,
    checked: find.options[key],
    keepOpen: true,
    onClick: () => find.change({ [key]: !find.options[key] }),
  }));
  return (
    <FindBar
      className="sheets-find"
      testId="sheets-find"
      title={labels.findTitle}
      closeLabel={labels.findClose}
      focus={focus}
      onClose={onClose}
      find={{
        value: query,
        onChange: find.setQuery,
        label: labels.findField,
        placeholder: labels.findPlaceholder,
        count,
        invalid: bad,
        tip,
      }}
      nav={{
        previousLabel: labels.findPrevious,
        nextLabel: labels.findNext,
        onPrevious: find.previous,
        onNext: find.next,
        disabled: matches.length === 0,
      }}
      replace={
        find.readOnly
          ? undefined
          : {
              open: find.replaceOpen,
              onToggle: () => find.setReplaceOpen(!find.replaceOpen),
              showLabel: labels.findShowReplace,
              hideLabel: labels.findHideReplace,
              value: find.replacement,
              onChange: find.setReplacement,
              label: labels.replaceField,
              placeholder: labels.replacePlaceholder,
              oneLabel: labels.replaceOne,
              allLabel: labels.replaceAllShort,
              allAriaLabel: labels.replaceAll,
              onReplaceOne: find.replaceOne,
              onReplaceAll: find.replaceAll,
              disabled: matches.length === 0,
            }
      }
      options={{
        label: labels.findOptions,
        activeCount: keys.filter(([key]) => find.options[key]).length,
        items,
      }}
    />
  );
}
