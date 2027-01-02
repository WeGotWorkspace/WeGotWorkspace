import type { AnyExtension, Editor } from "@tiptap/core";
import type { TextEditorPageSetup } from "@/lib/page-format";

/**
 * Pages for a Docs editor: our own page engine (#3308, `text-editor-page-engine.ts`).
 * Decorations only: the document, Markdown, Yjs and undo never see the pages.
 *
 * The engine is registered by the apps that draw pages (`text-editor-page-engine-register.ts`,
 * imported by Docs), so the editor core and the apps without pages (Notes, Meet, Sheets, Mail)
 * do not load it. Without a registered engine an editor has no pages.
 */
export type TextEditorPageEngineImpl = {
  create(setup: TextEditorPageSetup, enabled: boolean): AnyExtension;
  apply(editor: Editor, setup: TextEditorPageSetup, enabled: boolean): void;
};

let engine: TextEditorPageEngineImpl | null = null;

export function registerTextEditorPageEngine(impl: TextEditorPageEngineImpl): void {
  engine = impl;
}

/** The page extension, or null when no app registered the engine. */
export function createTextEditorPagination(
  setup: TextEditorPageSetup,
  enabled: boolean,
): AnyExtension | null {
  return engine?.create(setup, enabled) ?? null;
}

/** Push a new page setup or pages on/off into a live editor without rebuilding it. */
export function applyTextEditorPageSetup(
  editor: Editor,
  setup: TextEditorPageSetup,
  enabled: boolean,
): void {
  engine?.apply(editor, setup, enabled);
}
