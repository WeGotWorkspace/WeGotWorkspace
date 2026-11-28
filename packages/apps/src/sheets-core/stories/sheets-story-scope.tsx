import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { TooltipProvider } from "@/ui/tooltip";
import type { EngineMode } from "@/sheets-core/src/engine/host";
import { SheetGrid } from "@/sheets-core/src/grid/sheet-grid";
import { single, type Selection } from "@/sheets-core/src/grid/selection";
import type { TouchVariant } from "@/sheets-core/src/grid/touch";
import { createMockWorkbookDoc, workbookDocFromText } from "@/sheets-core/src/mock/mock-workbook";
import { sheetCells } from "@/sheets-core/src/model/file";
import { sheetIds } from "@/sheets-core/src/model/workbook";
import { useSheetsBook } from "@/sheets-core/src/use-sheets-book";
import { useSheetsCommands } from "@/sheets-core/src/use-sheets-commands";
import "@/sheets-core/src/sheets-workspace.css";

/** Pane stories render inside the workspace scope so tokens and fonts match the app. */
export function SheetsStoryScope({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <TooltipProvider delayDuration={200}>
      <div className={`sheets-workspace ${className ?? ""}`}>{children}</div>
    </TooltipProvider>
  );
}

/** A fresh mock workbook doc per story render. */
export function useMockDoc(rowCount = 3000): Y.Doc {
  return useMemo(() => createMockWorkbookDoc(rowCount), [rowCount]);
}

/** A fresh doc from YCSV text per story render. */
export function useDocFromText(text: string): Y.Doc {
  return useMemo(() => workbookDocFromText(text), [text]);
}

/** Test hook: file-form cells of a sheet (what the .ycsv would hold). */
export function fileCells(doc: Y.Doc, sheetIndex = 0): string[][] {
  return sheetCells(doc, sheetIds(doc)[sheetIndex] ?? "");
}

type User = { id: string; name: string; color: string };

export type SheetGridHarnessProps = {
  doc: Y.Doc;
  sheetIndex?: number;
  engine?: EngineMode;
  focusModel?: "descendant" | "cell";
  touchVariant?: TouchVariant;
  awareness?: Awareness;
  user?: User;
  remoteWindowMs?: number;
  /** Exposes the doc on `window.__sheetDoc` for play tests. */
  onDoc?: (doc: Y.Doc) => void;
};

/** The spike grid alone (no shell), on paper, with its own status line. */
export function SheetGridHarness({
  doc,
  sheetIndex = 0,
  engine = "main",
  focusModel = "cell",
  touchVariant = "b",
  awareness,
  user,
  remoteWindowMs,
  onDoc,
}: SheetGridHarnessProps) {
  const { book, values, undo } = useSheetsBook(doc, engine);
  const sheetId = book.sheetIds()[sheetIndex] ?? book.sheetIds()[0] ?? "";
  useEffect(() => {
    onDoc?.(doc);
  }, [doc, onDoc]);
  return (
    <SheetsStoryScope className="flex h-full min-h-0 flex-col">
      <div className="sheets-workspace__paper paper-sheet flex min-h-0 flex-1">
        <SheetGrid
          key={sheetId}
          book={book}
          sheetId={sheetId}
          values={values}
          undo={undo}
          focusModel={focusModel}
          touchVariant={touchVariant}
          awareness={awareness}
          user={user}
          remoteWindowMs={remoteWindowMs}
        />
      </div>
    </SheetsStoryScope>
  );
}

/**
 * Two people on two synced docs plus a third peer ("Chris") who only exists in awareness
 * (spike 6's multi-caret story).
 */
export function useTwoUserSessions(text: string) {
  return useMemo(() => {
    const a = workbookDocFromText(text);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a), "remote");
    a.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") Y.applyUpdate(b, update, "remote");
    });
    b.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") Y.applyUpdate(a, update, "remote");
    });
    const docs = [a, b];
    const awareness = docs.map((doc) => new Awareness(doc));
    const bot = new Awareness(new Y.Doc());
    const all = [...awareness, bot];
    for (const from of all)
      from.on(
        "update",
        (
          { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
          origin: unknown,
        ) => {
          if (origin === "remote") return;
          const update = encodeAwarenessUpdate(from, [...added, ...updated, ...removed]);
          for (const to of all) if (to !== from) applyAwarenessUpdate(to, update, "remote");
        },
      );
    return { docs, awareness, bot };
  }, [text]);
}

/** What a pane needs from the workspace: doc, the active sheet's view, a selection and commands. */
export function useMockSheetState(
  rowCount = 40,
  sheetIndex = 0,
  initial: { r: number; c: number } = { r: 0, c: 0 },
) {
  const doc = useMockDoc(rowCount);
  const { book, version } = useSheetsBook(doc);
  const sheetId = book.sheetIds()[sheetIndex] ?? book.sheetIds()[0] ?? "";
  const view = book.view(sheetId)!;
  const [selection, setSelection] = useState<Selection>(() => single(initial));
  const { state, commands } = useSheetsCommands(doc, view, selection, version);
  return { doc, book, view, version, selection, setSelection, state, commands };
}
