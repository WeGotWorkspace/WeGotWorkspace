import { useSyncExternalStore } from "react";

/**
 * How a Docs document reads: the face of its headings and of its body text, and the body's line
 * height. Choices only: nothing is written into
 * the document, so the same file reads in whatever its reader has chosen.
 */
export const DOCS_FONTS = ["sans", "serif"] as const;
export type DocsFont = (typeof DOCS_FONTS)[number];

export const DOCS_LINE_HEIGHTS = ["compact", "comfortable", "relaxed"] as const;
export type DocsLineHeight = (typeof DOCS_LINE_HEIGHTS)[number];

export type DocsFonts = {
  headings: DocsFont;
  body: DocsFont;
  bodyLineHeight: DocsLineHeight;
};

/** What an unset device gets: sans for bothand a comfortable line. */
export const DEFAULT_DOCS_FONTS: DocsFonts = {
  headings: "sans",
  body: "sans",
  bodyLineHeight: "comfortable",
};

export function isDocsFont(value: unknown): value is DocsFont {
  return value === "sans" || value === "serif";
}

export function isDocsLineHeight(value: unknown): value is DocsLineHeight {
  return (DOCS_LINE_HEIGHTS as readonly unknown[]).includes(value);
}

/** What a document can set for itself: any part, or none (it follows the default). */
export type DocsFontsOverride = Partial<DocsFonts>;

/** One part's choice in the dialog: a value, or `default` to follow Docs settings. */
export type DocsFontChoice<K extends keyof DocsFonts = keyof DocsFonts> = DocsFonts[K] | "default";

const GUARDS: { [K in keyof DocsFonts]: (value: unknown) => value is DocsFonts[K] } = {
  headings: isDocsFont,
  body: isDocsFont,
  bodyLineHeight: isDocsLineHeight,
};

const KEYS = Object.keys(GUARDS) as (keyof DocsFonts)[];

function pick(record: Record<string, unknown>): DocsFontsOverride {
  const out: Record<string, unknown> = {};
  for (const key of KEYS) if (GUARDS[key](record[key])) out[key] = record[key];
  return out as DocsFontsOverride;
}

/** The valid parts of a stored override, or undefined when none is left. */
export function parseDocsFontsOverride(value: unknown): DocsFontsOverride | undefined {
  if (!value || typeof value !== "object") return undefined;
  const override = pick(value as Record<string, unknown>);
  return Object.keys(override).length > 0 ? override : undefined;
}

export const docsFontLabels = {
  settingsTypography: "Typography",
  settingsHeadingFont: "Heading font",
  settingsHeadingFontDescription: "The face headings read in, in every document",
  settingsBodyFont: "Body font",
  settingsBodyFontDescription: "The face text reads in, in every document",
  settingsBodyLineHeight: "Body line height",
  settingsBodyLineHeightDescription: "How much air there is between lines of text",
  fontSans: "Sans",
  fontSerif: "Serif",
  lineCompact: "Compact",
  lineComfortable: "Comfortable",
  lineRelaxed: "Relaxed",
  fontDefault: "Default",
  menuItem: "Document typography…",
  dialogTitle: "Document typography",
  dialogDescription: "For the whole document. Default follows Docs settings.",
  done: "Done",
} as const;

export function docsFontLabel(font: DocsFont): string {
  return font === "serif" ? docsFontLabels.fontSerif : docsFontLabels.fontSans;
}

const LINE_LABELS: Record<DocsLineHeight, string> = {
  compact: docsFontLabels.lineCompact,
  comfortable: docsFontLabels.lineComfortable,
  relaxed: docsFontLabels.lineRelaxed,
};

export function docsLineHeightLabel(value: DocsLineHeight): string {
  return LINE_LABELS[value];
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
    return { ...DEFAULT_DOCS_FONTS, ...(record ? pick(record) : {}) };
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
