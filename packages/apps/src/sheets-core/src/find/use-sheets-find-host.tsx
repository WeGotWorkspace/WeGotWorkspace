// #2653: the find bar as the workspace hosts it: the chords that open it, stepping to a cell
// (on another sheet too, without taking the keyboard from the bar), the tint in the grid.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import type { Cell, Selection } from "../grid/selection";
import { single } from "../grid/selection";
import type { SheetsLabels } from "../sheets-labels";
import { SheetsFindMarks } from "./sheets-find-marks";
import { SheetsFindBar, type FindFocus } from "./sheets-find-bar";
import { useSheetsFind, type SheetsFindInput } from "./use-sheets-find";

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** ⌘F / Ctrl+F: find. Replace: Ctrl+H, and ⌘⇧H on a Mac (⌘H hides the app there). */
export function findChord(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "code">,
  mac = isMac(),
): "find" | "replace" | null {
  if (event.altKey) return null;
  const mod = mac ? event.metaKey : event.ctrlKey;
  if (mod && !event.shiftKey && event.code === "KeyF") return "find";
  if (event.code !== "KeyH") return null;
  if (event.ctrlKey && !event.metaKey && !event.shiftKey) return "replace";
  return mac && event.metaKey && event.shiftKey && !event.ctrlKey ? "replace" : null;
}

export function useSheetsFindHost({
  enabled,
  labels,
  editorRef,
  goToRef,
  selectSheet,
  selection,
  showAction,
  ...input
}: Omit<SheetsFindInput, "selected" | "goTo" | "onAction" | "messages"> & {
  enabled: boolean;
  labels: SheetsLabels;
  editorRef: RefObject<HTMLDivElement | null>;
  goToRef: MutableRefObject<((cell: Cell) => void) | null>;
  selectSheet: (sheetId: string, sel?: Selection, focus?: boolean) => void;
  selection: Selection;
  showAction: (message: string) => void;
}) {
  const { activeId } = input;
  const goTo = useCallback(
    (sheetId: string, cell: Cell) => {
      if (sheetId === activeId) goToRef.current?.(cell);
      else selectSheet(sheetId, single(cell), false);
    },
    [activeId, goToRef, selectSheet],
  );
  const find = useSheetsFind({
    ...input,
    selected: selection.active,
    goTo,
    onAction: showAction,
    messages: { replaced: labels.findReplaced, skipped: labels.findSkipped },
  });
  const [focus, setFocus] = useState<FindFocus>({ n: 0, target: "find" });
  const { openFind, close } = find;
  const ask = useCallback(
    (withReplace: boolean) => {
      openFind(withReplace);
      setFocus((now) => ({ n: now.n + 1, target: withReplace ? "replace" : "find" }));
    },
    [openFind],
  );
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const chord = findChord(event);
      if (!chord || event.defaultPrevented) return;
      if ((event.target as HTMLElement | null)?.closest("[role=dialog]")) return;
      event.preventDefault();
      ask(chord === "replace");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, ask]);
  const closeBar = useCallback(() => {
    close();
    // The grid's tab stop takes the keyboard back.
    editorRef.current?.querySelector<HTMLElement>('.sx-root [tabindex="0"]')?.focus();
  }, [close, editorRef]);

  const bar: ReactNode = enabled ? (
    <>
      {find.open ? (
        <SheetsFindMarks
          matches={find.matches}
          current={find.current}
          sheetId={activeId}
          query={find.query}
          options={find.options}
          version={input.version}
        />
      ) : null}
      <SheetsFindBar find={find} labels={labels} focus={focus} onClose={closeBar} />
    </>
  ) : null;
  // From the ⋮ menu: open the bar once the menu has closed. Radix hands focus back to the
  // menu's trigger on close, which took it from the Replace field the bar had just focused.
  const fromMenuRef = useRef(false);
  const openFindFromMenu = useCallback(() => {
    fromMenuRef.current = true;
  }, []);
  const onMenuCloseAutoFocus = useCallback(
    (event: Event) => {
      if (!fromMenuRef.current) return;
      fromMenuRef.current = false;
      event.preventDefault();
      ask(true);
    },
    [ask],
  );
  return { bar, openFindFromMenu, onMenuCloseAutoFocus };
}
