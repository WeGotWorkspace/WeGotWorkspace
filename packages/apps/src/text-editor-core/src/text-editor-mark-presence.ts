import type { Mark, Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import {
  AddMarkStep,
  AddNodeMarkStep,
  AttrStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
} from "@tiptap/pm/transform";

/**
 * Whether the document holds any mark of a kind (suggestions, comments), kept per
 * transaction. The helpers that list suggestions or comments then answer "none" without
 * walking a long document on every key, which is the common case: most documents hold none.
 *
 * With none before a transaction, only the content it inserts and the marks and attributes it
 * sets are looked at. With some, the document is walked again (the transaction may have
 * removed the last one).
 */

type PresenceRules = {
  marks: ReadonlySet<string>;
  /** A block attribute that also counts (suggestions: `dataTracked`). */
  blockAttr?: string;
};

function nodeMatches(node: ProseMirrorNode, rules: PresenceRules): boolean {
  if (rules.blockAttr && node.isBlock && node.attrs[rules.blockAttr]) return true;
  return node.isText && node.marks.some((mark) => rules.marks.has(mark.type.name));
}

function contains(node: ProseMirrorNode, rules: PresenceRules): boolean {
  if (nodeMatches(node, rules)) return true;
  let found = false;
  node.descendants((child) => {
    if (found) return false;
    if (nodeMatches(child, rules)) found = true;
    return !found;
  });
  return found;
}

function sliceContains(slice: Slice, rules: PresenceRules): boolean {
  let found = false;
  slice.content.forEach((node) => {
    if (!found && contains(node, rules)) found = true;
  });
  return found;
}

/** Can this step add a match? `null` when the step type is unknown here. */
function stepMayAdd(step: unknown, rules: PresenceRules): boolean | null {
  if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
    return sliceContains((step as unknown as { slice: Slice }).slice, rules);
  }
  if (step instanceof AddMarkStep || step instanceof AddNodeMarkStep) {
    return rules.marks.has((step as unknown as { mark: Mark }).mark.type.name);
  }
  if (step instanceof AttrStep) {
    const { attr, value } = step as unknown as { attr: string; value: unknown };
    return attr === rules.blockAttr && Boolean(value);
  }
  if (step instanceof RemoveMarkStep || step instanceof RemoveNodeMarkStep) return false;
  return null;
}

function nextPresence(tr: Transaction, before: boolean, rules: PresenceRules): boolean {
  if (!tr.docChanged) return before;
  if (before) return contains(tr.doc, rules);
  for (const step of tr.steps) {
    const mayAdd = stepMayAdd(step, rules);
    if (mayAdd === null) return contains(tr.doc, rules);
    if (mayAdd) return true;
  }
  return false;
}

function presence(name: string, rules: PresenceRules) {
  const key = new PluginKey<boolean>(name);
  return {
    key,
    /** Whether `doc` holds a match, by walking it. */
    inDocument: (doc: ProseMirrorNode) => contains(doc, rules),
    plugin: () =>
      new Plugin<boolean>({
        key,
        state: {
          init: (_config, state) => contains(state.doc, rules),
          apply: (tr, before) => nextPresence(tr, before, rules),
        },
      }),
    /** False only when there is certainly none. Without the plugin it walks the document. */
    mayHave: (state: EditorState) => key.getState(state) ?? contains(state.doc, rules),
  };
}

/** Suggestions: an `insertion`, `deletion` or `formatChange` mark, or a block with `dataTracked`. */
export const trackPresence = presence("textEditorTrackPresence", {
  marks: new Set(["insertion", "deletion", "formatChange"]),
  blockAttr: "dataTracked",
});

/** Comments: a `comment` mark. */
export const commentPresence = presence("textEditorCommentPresence", {
  marks: new Set(["comment"]),
});

export const createTrackPresencePlugin = trackPresence.plugin;
export const stateMayHaveTrackChanges = trackPresence.mayHave;
export const documentHasTrackChanges = trackPresence.inDocument;
