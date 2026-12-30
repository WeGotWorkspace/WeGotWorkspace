/**
 * Which page engine draws Docs pages (#3308): `library` (`tiptap-pagination-plus`, the default)
 * or `engine` (our own, `text-editor-page-engine.ts`). Read once when an editor is created.
 * A browser can try the engine with `localStorage["wgw.docs.pageEngine"] = "engine"`; the
 * default only changes in the PR that removes the library.
 */
export type TextEditorPageEngineMode = "library" | "engine";

export const TEXT_EDITOR_PAGE_ENGINE_STORAGE_KEY = "wgw.docs.pageEngine";

const DEFAULT_MODE: TextEditorPageEngineMode = "library";

function storedMode(): string | null {
  try {
    return typeof window === "undefined"
      ? null
      : window.localStorage.getItem(TEXT_EDITOR_PAGE_ENGINE_STORAGE_KEY);
  } catch {
    // Storage blocked (private mode, sandboxed frame): the default applies.
    return null;
  }
}

export function textEditorPageEngineMode(): TextEditorPageEngineMode {
  const stored = storedMode();
  return stored === "engine" || stored === "library" ? stored : DEFAULT_MODE;
}
