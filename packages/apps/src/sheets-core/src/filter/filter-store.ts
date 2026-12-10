// #2654: the filter of each sheet is the person's own view (YCSV §13), not part of the file: it
// lives in this browser, per document and sheet, so it survives a refresh and nobody else sees it.
import { useCallback, useSyncExternalStore } from "react";
import type { SheetFilter } from "./filter";

export const SHEET_FILTER_STORAGE_KEY = "wgw.ui.sheets.filters";
export const SHEET_FILTER_MAX_DOCUMENTS = 100;

type Stored = Record<string, { at: number; sheets: Record<string, NonNullable<SheetFilter>> }>;

function parseFilter(value: unknown): NonNullable<SheetFilter> | null {
  const excluded = (value as { excluded?: unknown } | null)?.excluded;
  if (!excluded || typeof excluded !== "object" || Array.isArray(excluded)) return null;
  const out: Record<string, string[]> = {};
  for (const [colId, list] of Object.entries(excluded)) {
    if (!Array.isArray(list)) continue;
    const values = list.filter((v): v is string => typeof v === "string");
    if (values.length > 0) out[colId] = values;
  }
  return { excluded: out };
}

function readAll(): Stored {
  try {
    const raw = window.localStorage.getItem(SHEET_FILTER_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Stored = {};
    for (const [doc, entry] of Object.entries(parsed as Record<string, unknown>)) {
      const e = entry as { at?: unknown; sheets?: unknown } | null;
      if (!e?.sheets || typeof e.sheets !== "object") continue;
      const sheets: Stored[string]["sheets"] = {};
      for (const [sheetId, f] of Object.entries(e.sheets)) {
        const filter = parseFilter(f);
        if (filter) sheets[sheetId] = filter;
      }
      out[doc] = { at: typeof e.at === "number" ? e.at : 0, sheets };
    }
    return out;
  } catch {
    return {};
  }
}

/** What this tab holds, per `docKey/sheetId`; the storage is only the copy that survives. */
const memory = new Map<string, SheetFilter>();
const listeners = new Set<() => void>();
/** Counts every write of any sheet's filter, for what must follow all of them. */
let changes = 0;
const loaded = new Set<string>();

const slot = (docKey: string, sheetId: string) => `${docKey}\u0000${sheetId}`;

function load(docKey: string, sheetId: string): SheetFilter {
  const id = slot(docKey, sheetId);
  if (!loaded.has(id)) {
    loaded.add(id);
    if (docKey && typeof window !== "undefined" && !memory.has(id))
      memory.set(id, readAll()[docKey]?.sheets[sheetId] ?? null);
  }
  return memory.get(id) ?? null;
}

/** The sheet's saved filter (read once per tab, then from memory). */
export function readSheetFilter(docKey: string, sheetId: string): SheetFilter {
  return load(docKey, sheetId);
}

/** Set (or, with null, remove) the sheet's filter. Without a `docKey` it lasts for this tab only. */
export function writeSheetFilter(
  docKey: string,
  sheetId: string,
  filter: SheetFilter,
  now: number = Date.now(),
): void {
  load(docKey, sheetId);
  memory.set(slot(docKey, sheetId), filter);
  if (docKey && typeof window !== "undefined") {
    try {
      const all = readAll();
      const entry = all[docKey] ?? { at: now, sheets: {} };
      if (filter) entry.sheets[sheetId] = filter;
      else delete entry.sheets[sheetId];
      entry.at = now;
      if (Object.keys(entry.sheets).length === 0) delete all[docKey];
      else all[docKey] = entry;
      const kept = Object.entries(all)
        .sort(([, a], [, b]) => b.at - a.at)
        .slice(0, SHEET_FILTER_MAX_DOCUMENTS);
      window.localStorage.setItem(
        SHEET_FILTER_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(kept)),
      );
    } catch {
      // Private mode or a full store: the filter is a convenience, so it stays in this tab only.
    }
  }
  changes += 1;
  listeners.forEach((listener) => listener());
}

export const getSheetFilterVersion = () => changes;

export const subscribeSheetFilters = (listener: () => void) => subscribe(listener);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The sheet's filter and a setter; every grid and toolbar button on the same sheet follows. */
export function useSheetFilter(docKey: string | undefined, sheetId: string) {
  const key = docKey ?? "";
  const filter = useSyncExternalStore(
    subscribe,
    () => load(key, sheetId),
    () => null,
  );
  const setFilter = useCallback(
    (next: SheetFilter) => writeSheetFilter(key, sheetId, next),
    [key, sheetId],
  );
  return [filter, setFilter] as const;
}

/** Test seam: forget what this tab holds. */
export function resetSheetFilterMemory(): void {
  memory.clear();
  loaded.clear();
}
