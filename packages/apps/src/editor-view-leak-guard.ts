/**
 * Fails a test file that leaves a ProseMirror `EditorView` alive (#2739).
 *
 * A live view keeps a `DOMObserver` with a 20 ms `flushSoon` timer and a
 * `selectionchange` listener. If the file ends first, the timer fires after
 * Vitest has removed jsdom's globals and the whole run reports
 * "ReferenceError: document is not defined", blamed on whichever file was
 * last. A destroyed view is safe: its `flush` returns early.
 *
 * So every view must be destroyed by the test that made it (`editor.destroy()`
 * or `view.destroy()` in teardown, or unmounting the React tree). This guard
 * tracks views and, once the file's own hooks have run, destroys any left
 * over and fails the file with the tests that created them.
 */
import { EditorView } from "@tiptap/pm/view";
import { afterAll, expect } from "vitest";

/** Real timer, captured before a test can install fake timers. */
const realSetTimeout = globalThis.setTimeout;

/** TipTap's `useEditor` destroys its editor one timer tick after unmount. */
const PENDING_DESTROY_GRACE_MS = 20;

type GuardedPrototype = {
  updatePluginViews: (this: EditorView, ...args: unknown[]) => void;
  destroy: (this: EditorView) => void;
  /** Shared by every evaluation of this file: the patch below runs once per worker. */
  __editorViewLeakGuard?: Map<EditorView, string>;
};

const proto = EditorView.prototype as unknown as GuardedPrototype;

if (!proto.__editorViewLeakGuard) {
  const views = new Map<EditorView, string>();
  proto.__editorViewLeakGuard = views;
  // The constructor calls updatePluginViews() last; later calls only re-add
  // a view that is still alive.
  const updatePluginViews = proto.updatePluginViews;
  proto.updatePluginViews = function (this: EditorView, ...args: unknown[]) {
    if (!this.isDestroyed && !views.has(this)) {
      views.set(this, expect.getState().currentTestName ?? "(outside a test)");
    }
    return updatePluginViews.apply(this, args);
  };
  const destroy = proto.destroy;
  proto.destroy = function (this: EditorView) {
    views.delete(this);
    return destroy.call(this);
  };
}

const liveViews = proto.__editorViewLeakGuard!;

afterAll(async () => {
  if (liveViews.size === 0) return;
  await new Promise((resolve) => realSetTimeout(resolve, PENDING_DESTROY_GRACE_MS));
  if (liveViews.size === 0) return;
  const leaks = [...liveViews.entries()];
  for (const [view] of leaks) view.destroy();
  liveViews.clear();
  const names = [...new Set(leaks.map(([, testName]) => testName))];
  throw new Error(
    `${leaks.length} ProseMirror EditorView(s) were never destroyed (#2739). ` +
      `Destroy every editor in teardown. Created by:\n- ${names.join("\n- ")}`,
  );
});
