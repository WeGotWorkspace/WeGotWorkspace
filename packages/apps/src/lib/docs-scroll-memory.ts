import { normalizeApiVirtualPath } from "@/lib/files/api-path";
import { sharedDeviceSignedOut } from "@/lib/offline/core/shared-device-local-storage";

/**
 * Where each Docs document was scrolled to, on this device: coming back to a document (from
 * another document or another app) lands where the person left off. Not part of the document
 * and not synced; a record per document path, oldest dropped beyond a limit.
 */
export const DOCS_SCROLL_STORAGE_KEY = "wgw.ui.docs.scroll";
export const DOCS_SCROLL_MAX_ENTRIES = 100;

type Entry = { top: number; at: number };
type Record_ = Record<string, Entry>;

function read(): Record_ {
  try {
    const raw = window.localStorage.getItem(DOCS_SCROLL_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record_ = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<Entry> | null;
      if (entry && typeof entry.top === "number" && Number.isFinite(entry.top) && entry.top >= 0) {
        out[key] = { top: entry.top, at: typeof entry.at === "number" ? entry.at : 0 };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function docsScrollKey(path: string): string {
  return normalizeApiVirtualPath(path);
}

/** The saved scroll offset (px) of a document, if it has one. */
export function readDocsScroll(path: string): number | null {
  if (typeof window === "undefined") return null;
  return read()[docsScrollKey(path)]?.top ?? null;
}

/** Remember the offset; the top of the document forgets the entry. Fails quietly. */
export function writeDocsScroll(path: string, top: number, now: number = Date.now()): void {
  if (typeof window === "undefined" || sharedDeviceSignedOut()) return;
  try {
    const key = docsScrollKey(path);
    const current = read();
    if (top <= 0) delete current[key];
    else current[key] = { top: Math.round(top), at: now };
    const kept = Object.entries(current)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, DOCS_SCROLL_MAX_ENTRIES);
    window.localStorage.setItem(DOCS_SCROLL_STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Private mode or a full store: the position is a convenience, so it is dropped.
  }
}
