import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  parseDocsFonts,
  useDocsFontsDefaultRaw,
  writeDocsFonts,
  type DocsFontChoice,
  type DocsFonts,
  type DocsFontsOverride,
} from "@/lib/docs-fonts";
import {
  parseDocsPageSetupOverrides,
  readDocsPageSetupOverridesRaw,
  resolveDocFontsOverride,
  subscribeDocsPageSetup,
  writeDocsFontsOverride,
} from "@/lib/docs-page-setup";

export type DocsFontsState = {
  /** What the document reads in: its own choice per part, else the default from Docs settings. */
  fonts: DocsFonts;
  /** The default from Docs settings. */
  defaults: DocsFonts;
  /** The document's own choices; a part it leaves out follows the default. */
  own: DocsFontsOverride;
  /** One part's face in this document, or `default` to follow Docs settings. Without a path, sets the default. */
  setFont: <K extends keyof DocsFonts>(key: K, choice: DocsFontChoice<K>) => void;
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
  const stored = useMemo(
    () => resolveDocFontsOverride(docPath, parseDocsPageSetupOverrides(overridesRaw)),
    [docPath, overridesRaw],
  );
  const defaults = useMemo(() => parseDocsFonts(defaultRaw), [defaultRaw]);
  const own = useMemo<DocsFontsOverride>(() => stored ?? {}, [stored]);
  const fonts = useMemo<DocsFonts>(() => ({ ...defaults, ...own }), [own, defaults]);
  const setFont = useCallback(
    <K extends keyof DocsFonts>(key: K, choice: DocsFontChoice<K>) => {
      if (!docPath) {
        if (choice !== "default") writeDocsFonts({ ...defaults, [key]: choice });
        return;
      }
      const next: DocsFontsOverride = { ...own };
      if (choice === "default") delete next[key];
      else next[key] = choice as DocsFonts[K];
      writeDocsFontsOverride(docPath, Object.keys(next).length > 0 ? next : null);
    },
    [docPath, own, defaults],
  );
  return { fonts, defaults, own, setFont };
}
