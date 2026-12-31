import type { Editor } from "@tiptap/core";
import {
  applyTextEditorPageEngineSetup,
  createTextEditorPageEngine,
} from "@/text-editor-core/src/text-editor-page-engine";
import type { TextEditorPageSetup } from "@/lib/page-format";

/**
 * Pages for a Docs editor: our own page engine (#3308, `text-editor-page-engine.ts`).
 * Decorations only: the document, Markdown, Yjs and undo never see the pages.
 */
export function createTextEditorPagination(setup: TextEditorPageSetup, enabled: boolean) {
  return createTextEditorPageEngine(setup, enabled);
}

/** Push a new page setup or pages on/off into a live editor without rebuilding it. */
export function applyTextEditorPageSetup(
  editor: Editor,
  setup: TextEditorPageSetup,
  enabled: boolean,
): void {
  applyTextEditorPageEngineSetup(editor, setup, enabled);
}
