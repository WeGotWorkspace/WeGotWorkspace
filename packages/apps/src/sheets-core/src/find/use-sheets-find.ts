// #2653: the state of the find bar: what is searched, the matches, stepping, and Replace.
// The current match is the first one at or after the selected cell, so stepping moves the
// selection and clicking elsewhere moves the search with it.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ValueSource } from "../engine/host";
import { getSheetFilterVersion, subscribeSheetFilters } from "../filter/filter-store";
import type { Cell } from "../grid/selection";
import type { Workbook } from "../model/view";
import {
  DEFAULT_FIND_OPTIONS,
  findInSheets,
  matchBefore,
  matchFrom,
  visibleMatches,
  type FindMatch,
  type FindResult,
  type FindOptions,
  type FindSheet,
} from "./find";
import { findSheetOf } from "./find-book";
import { replaceMatches } from "./find-replace";

export type SheetsFindInput = {
  book: Workbook;
  values: ValueSource;
  /** Changes with every edit of the document. */
  version: number;
  activeId: string;
  /** The sheets a person can reach (hidden sheets are left out), in order. */
  sheetIds: readonly string[];
  selected: Cell;
  filterKey?: string;
  readOnly: boolean;
  /** Selects a cell, on another sheet too; keeps the keyboard where it is. */
  goTo: (sheetId: string, cell: Cell) => void;
  /** A change done (Replace all): shown with Undo. */
  onAction: (message: string) => void;
  messages: {
    replaced: (count: number) => string;
    skipped: (count: number) => string;
  };
};

export function useSheetsFind(input: SheetsFindInput) {
  const { book, values, version, activeId, sheetIds, selected, filterKey, readOnly, goTo } = input;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [options, setOptions] = useState<FindOptions>(DEFAULT_FIND_OPTIONS);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const valuesVersion = useSyncExternalStore(values.subscribe, values.getVersion);
  const filterVersion = useSyncExternalStore(subscribeSheetFilters, getSheetFilterVersion);

  const result = useMemo<FindResult>(() => {
    if (!open || query === "") return { matches: [], problem: null };
    const ids = options.allSheets ? sheetIds : [activeId];
    const sheets = ids
      .map((id) => findSheetOf(book, values, id, filterKey, options.formulas))
      .filter((sheet): sheet is FindSheet => sheet !== null);
    return findInSheets(sheets, query, options);
    // `version` and `valuesVersion` stand for the cells, `filterVersion` for the person's filter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    query,
    options,
    book,
    values,
    activeId,
    sheetIds,
    filterKey,
    version,
    valuesVersion,
    filterVersion,
  ]);
  const all = result.matches;
  const visible = useMemo(() => visibleMatches(all), [all]);
  const order = options.allSheets ? sheetIds : [activeId];
  const at = { sheetId: activeId, ...selected };
  const current = matchFrom(visible, at, order);
  const position = current ? visible.indexOf(current) + 1 : 0;

  const jump = useCallback(
    (match: FindMatch | undefined) => match && goTo(match.sheetId, { r: match.r, c: match.c }),
    [goTo],
  );
  // A new search (typing, an option) makes the first match at or after the selection the active
  // one: the selection goes there, and the cursor stays in the field. Clicking elsewhere only
  // moves the search along.
  useEffect(() => {
    if (!open || !current) return;
    if (current.sheetId !== activeId || current.r !== selected.r || current.c !== selected.c)
      jump(current);
    // Only a change of the search itself moves the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, options]);
  const next = () => jump(matchFrom(visible, at, order, true));
  const previous = () => jump(matchBefore(visible, at, order));

  const change = (patch: Partial<FindOptions>) => setOptions((now) => ({ ...now, ...patch }));
  // The result is a toast (with Undo), as for every other key action; nothing stays in the bar.
  const run = (matches: FindMatch[], what: "one" | "all") => {
    const result = replaceMatches(book, matches, query, replacement, options);
    const skipped = result.skipped > 0 ? ` ${input.messages.skipped(result.skipped)}` : "";
    if (what === "all" || result.skipped > 0)
      input.onAction(`${input.messages.replaced(result.replaced)}${skipped}`);
  };
  const replaceOne = () => {
    if (readOnly || !current) return;
    run([current], "one");
    jump(matchFrom(visible, current, order, true));
  };
  const replaceAll = () => {
    if (!readOnly && visible.length > 0) run(visible, "all");
  };

  const openFind = (withReplace = false) => {
    setOpen(true);
    if (withReplace && !readOnly) setReplaceOpen(true);
  };
  return {
    open,
    replaceOpen: replaceOpen && !readOnly,
    setReplaceOpen,
    openFind,
    close: () => setOpen(false),
    query,
    setQuery,
    replacement,
    setReplacement,
    options,
    change,
    matches: visible,
    /** Why there is nothing to show: a pattern that is not valid, too complex, or too slow. */
    problem: result.problem,
    /** Matches in hidden rows or columns, or filtered out: not stepped to, not replaced. */
    hiddenCount: all.length - visible.length,
    current,
    position,
    next,
    previous,
    replaceOne,
    replaceAll,
    readOnly,
  };
}

export type SheetsFind = ReturnType<typeof useSheetsFind>;
