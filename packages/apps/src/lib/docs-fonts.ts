import { useSyncExternalStore } from "react";

/**
 * The faces a Docs document can read in. Headings and body text each take one, so a
 * document can set serif headings over sans text. Choices only: a face is never written
 * into the document, so the same file reads in whatever its reader has chosen.
 */
export const DOCS_FONTS = ["sans", "serif"] as const;
export type DocsFont = (typeof DOCS_FONTS)[number];

export type DocsFonts = { headings: DocsFont; body: DocsFont };

/** What an unset device gets: sans for both, as before. */
export const DEFAULT_DOCS_FONTS: DocsFonts = { headings: "sans", body: "sans" };

export function isDocsFont(value: unknown): value is DocsFont {
  return value === "sans" || value === "serif";
}

export function isDocsFonts(value: unknown): value is DocsFonts {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return isDocsFont(record.headings) && isDocsFont(record.body);
}

export const docsFontLabels = {
  settingsHeadingFont: "Heading font",
  settingsHeadingFontDescription: "The face headings read in, in every document",
  settingsBodyFont: "Body font",
  settingsBodyFontDescription: "The face text reads in, in every document",
  fontSans: "Sans",
  fontSerif: "Serif",
  fontDefault: "Settings default",
  fontMultiple: "Multiple fonts",
  fontMenu: "Font",
  headings: "Headings",
  body: "Body",
} as const;

export function docsFontLabel(font: DocsFont): string {
  return font === "serif" ? docsFontLabels.fontSerif : docsFontLabels.fontSans;
}

/** What the format bar shows: the face, or that headings and text differ. */
export function docsFontsButtonLabel(fonts: DocsFonts): string {
  return fonts.headings === fonts.body ? docsFontLabel(fonts.body) : docsFontLabels.fontMultiple;
}

/** The device default (Docs settings). A document's own choice lives with its page setup. */
export const DOCS_FONTS_STORAGE_KEY = "wgw.ui.docs.fonts";
const CHANGE_EVENT = "wgw:docs-fonts";

let unsavedRaw: string | undefined;

/** Raw stored default (or this tab's unsaved choice): a stable `useSyncExternalStore` snapshot. */
export function readDocsFontsRaw(): string | null {
  if (unsavedRaw !== undefined) return unsavedRaw;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(DOCS_FONTS_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function parseDocsFonts(raw: string | null): DocsFonts {
  if (!raw) return DEFAULT_DOCS_FONTS;
  try {
    const record = JSON.parse(raw) as Record<string, unknown> | null;
    return {
      headings: isDocsFont(record?.headings) ? record.headings : DEFAULT_DOCS_FONTS.headings,
      body: isDocsFont(record?.body) ? record.body : DEFAULT_DOCS_FONTS.body,
    };
  } catch {
    return DEFAULT_DOCS_FONTS;
  }
}

export function readDocsFonts(): DocsFonts {
  return parseDocsFonts(readDocsFontsRaw());
}

/** Returns false when storage rejects the write; this tab keeps following the value. */
export function writeDocsFonts(next: DocsFonts): boolean {
  if (typeof window === "undefined") return false;
  const raw = JSON.stringify(next);
  let saved = false;
  try {
    window.localStorage.setItem(DOCS_FONTS_STORAGE_KEY, raw);
    saved = true;
  } catch {
    // Private mode can reject the write.
  }
  unsavedRaw = saved ? undefined : raw;
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return saved;
}

/** This tab (change event) and other tabs (`storage` event). */
export function subscribeDocsFonts(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== DOCS_FONTS_STORAGE_KEY) return;
    unsavedRaw = undefined;
    listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The device default, live across editors and tabs. */
export function useDocsFontsDefaultRaw(): string | null {
  return useSyncExternalStore(subscribeDocsFonts, readDocsFontsRaw, () => null);
}
