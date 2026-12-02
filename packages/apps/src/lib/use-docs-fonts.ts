import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  DEFAULT_DOCS_FONTS,
  parseDocsFonts,
  useDocsFontsDefaultRaw,
  writeDocsFonts,
  type DocsFont,
  type DocsFonts,
} from "@/lib/docs-fonts";
import {
  parseDocsPageSetupOverrides,
  readDocsPageSetupOverridesRaw,
  resolveDocFontsOverride,
  subscribeDocsPageSetup,
  writeDocsFontsOverride,
} from "@/lib/docs-page-setup";

export type DocsFontsState = {
  /** What the document reads in: its own choice, else the default from Docs settings. */
  fonts: DocsFonts;
  /** Whether the document has its own choice. */
  overridden: boolean;
  /** One face for the headings or the body in this document (the default, without a path). */
  setFont: (part: keyof DocsFonts, font: DocsFont) => void;
  /** Back to the default from Docs settings. */
  useDefault: () => void;
};

/**
 * One document's fonts, live across editors and tabs on this device. Without a path (a
 * preview) a choice changes the default.
 */
export function useDocsFonts(docPath?: string | null): DocsFontsState {
  const defaultRaw = useDocsFontsDefaultRaw();
  const overridesRaw = useSyncExternalStore(
    subscribeDocsPageSetup,
    readDocsPageSetupOverridesRaw,
    () => null,
  );
  const own = useMemo(
    () => resolveDocFontsOverride(docPath, parseDocsPageSetupOverrides(overridesRaw)),
    [docPath, overridesRaw],
  );
  const defaults = useMemo(() => parseDocsFonts(defaultRaw), [defaultRaw]);
  const fonts = own ?? defaults ?? DEFAULT_DOCS_FONTS;
  const setFont = useCallback(
    (part: keyof DocsFonts, font: DocsFont) => {
      const next = { ...fonts, [part]: font };
      if (docPath) writeDocsFontsOverride(docPath, next);
      else writeDocsFonts(next);
    },
    [docPath, fonts],
  );
  const useDefault = useCallback(() => {
    if (docPath) writeDocsFontsOverride(docPath, null);
  }, [docPath]);
  return { fonts, overridden: Boolean(own), setFont, useDefault };
}
