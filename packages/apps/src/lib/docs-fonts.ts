import { useSyncExternalStore } from "react";

/**
 * How a Docs document reads: the face of its headings and of its body text, and the body's line
 * height. Choices only: nothing is written into
 * the document, so the same file reads in whatever its reader has chosen.
 */
/**
 * The faces, named for the face itself (not for a role like "sans"), so what a document or a
 * device has chosen keeps meaning the same face when the app's own fonts change later.
 */
export const DOCS_FONTS = ["jakarta", "we-got-sans", "we-got-serif"] as const;
export type DocsFont = (typeof DOCS_FONTS)[number];

export const DOCS_LINE_HEIGHTS = ["compact", "comfortable", "relaxed"] as const;
export type DocsLineHeight = (typeof DOCS_LINE_HEIGHTS)[number];

export type DocsFonts = {
  headings: DocsFont;
  body: DocsFont;
  bodyLineHeight: DocsLineHeight;
};

/** What an unset device gets: Plus Jakarta Sans for both, as every document read before, and a comfortable line. */
export const DEFAULT_DOCS_FONTS: DocsFonts = {
  headings: "jakarta",
  body: "jakarta",
  bodyLineHeight: "comfortable",
};

export function isDocsFont(value: unknown): value is DocsFont {
  return (DOCS_FONTS as readonly unknown[]).includes(value);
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

/** What the first version stored, before the faces were named for themselves. */
const LEGACY_FONT_IDS: Record<string, DocsFont> = {
  sans: "jakarta",
  brand: "we-got-sans",
  serif: "we-got-serif",
};

function pick(record: Record<string, unknown>): DocsFontsOverride {
  const out: Record<string, unknown> = {};
  for (const key of KEYS) {
    const raw = record[key];
    const value =
      (key === "headings" || key === "body") && typeof raw === "string"
        ? (LEGACY_FONT_IDS[raw] ?? raw)
        : raw;
    if (GUARDS[key](value)) out[key] = value;
  }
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
  fontJakarta: "Plus Jakarta Sans",
  fontWeGotSans: "We Got Sans",
  fontWeGotSerif: "We Got Serif",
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
  if (font === "we-got-serif") return docsFontLabels.fontWeGotSerif;
  return font === "we-got-sans" ? docsFontLabels.fontWeGotSans : docsFontLabels.fontJakarta;
}

const LINE_LABELS: Record<DocsLineHeight, string> = {
  compact: docsFontLabels.lineCompact,
  comfortable: docsFontLabels.lineComfortable,
  relaxed: docsFontLabels.lineRelaxed,
};

export function docsLineHeightLabel(value: DocsLineHeight): string {
  return LINE_LABELS[value];
}

/**
 * One app's device default: stored on this browser, live across editors and tabs. Docs and
 * Notes each keep their own, under their own key.
 */
export function createFontsStore(storageKey: string, changeEvent: string) {
  let unsavedRaw: string | undefined;

  /** Raw stored default (or this tab's unsaved choice): a stable `useSyncExternalStore` snapshot. */
  function readRaw(): string | null {
    if (unsavedRaw !== undefined) return unsavedRaw;
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  }

  function parse(raw: string | null): DocsFonts {
    if (!raw) return DEFAULT_DOCS_FONTS;
    try {
      const record = JSON.parse(raw) as Record<string, unknown> | null;
      return { ...DEFAULT_DOCS_FONTS, ...(record ? pick(record) : {}) };
    } catch {
      return DEFAULT_DOCS_FONTS;
    }
  }

  /** Returns false when storage rejects the write; this tab keeps following the value. */
  function write(next: DocsFonts): boolean {
    if (typeof window === "undefined") return false;
    const raw = JSON.stringify(next);
    let saved = false;
    try {
      window.localStorage.setItem(storageKey, raw);
      saved = true;
    } catch {
      // Private mode can reject the write.
    }
    unsavedRaw = saved ? undefined : raw;
    window.dispatchEvent(new Event(changeEvent));
    return saved;
  }

  /** This tab (change event) and other tabs (`storage` event). */
  function subscribe(listener: () => void): () => void {
    if (typeof window === "undefined") return () => {};
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== storageKey) return;
      unsavedRaw = undefined;
      listener();
    };
    window.addEventListener(changeEvent, listener);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(changeEvent, listener);
      window.removeEventListener("storage", onStorage);
    };
  }

  return {
    readRaw,
    parse,
    read: (): DocsFonts => parse(readRaw()),
    write,
    subscribe,
    /** The device default, live across editors and tabs. */
    useRaw: (): string | null => useSyncExternalStore(subscribe, readRaw, () => null),
  };
}

/** The device default (Docs settings). A document's own choice lives with its page setup. */
export const DOCS_FONTS_STORAGE_KEY = "wgw.ui.docs.fonts";

const docsFontsStore = createFontsStore(DOCS_FONTS_STORAGE_KEY, "wgw:docs-fonts");

export const readDocsFontsRaw = docsFontsStore.readRaw;
export const parseDocsFonts = docsFontsStore.parse;
export const readDocsFonts = docsFontsStore.read;
export const writeDocsFonts = docsFontsStore.write;
export const subscribeDocsFonts = docsFontsStore.subscribe;
export const useDocsFontsDefaultRaw = docsFontsStore.useRaw;
