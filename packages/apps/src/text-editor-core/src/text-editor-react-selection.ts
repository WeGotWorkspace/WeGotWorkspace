import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

/**
 * Keeps React's commits from walking the whole editor (#3308).
 *
 * Before every commit, React DOM saves the selection of the focused element so it can restore
 * it if the commit moves focus. For a contenteditable it works out the selection as text offsets
 * by walking every node of the element: on a long Doc that is the whole book, on every React
 * commit while the editor has focus (about 85 ms per key at 4x CPU slowdown on the 1,000-page
 * book). For an element with `selectionStart` React reads that instead.
 *
 * So the editor's root answers `selectionStart`, `selectionEnd` and `value` (React reads its
 * length when it restores). React only restores when a commit moved focus away; ProseMirror
 * puts its own selection back from its state when the editor has focus again, so nothing is
 * lost.
 */

const FIELDS = ["selectionStart", "selectionEnd", "value"] as const;

export const reactSelectionKey = new PluginKey("textEditorReactSelection");

export function shieldFromReactSelection(dom: HTMLElement): () => void {
  const answers: Record<(typeof FIELDS)[number], unknown> = {
    selectionStart: 0,
    selectionEnd: 0,
    value: "",
  };
  for (const field of FIELDS) {
    Object.defineProperty(dom, field, {
      configurable: true,
      get: () => answers[field],
      // React writes the saved offsets back when it restores: nothing to do.
      set: () => undefined,
    });
  }
  return () => {
    for (const field of FIELDS) delete (dom as unknown as Record<string, unknown>)[field];
  };
}

export const TextEditorReactSelection = Extension.create({
  name: "textEditorReactSelection",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: reactSelectionKey,
        view: (view) => ({ destroy: shieldFromReactSelection(view.dom) }),
      }),
    ];
  },
});
