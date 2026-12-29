import type { Editor } from "@/text-editor-core/src/text-editor";
import { signatureBlockHtml, signatureBlockText } from "@/mail-core/src/mail-compose-model";

/** Text compared without its spacing: the editor drops the space before a line break. */
const squash = (value: string) => value.replace(/\s+/g, "");

/**
 * Puts `to` in the text where the signature `from` stands (none: removes it). When `from` is
 * not found as written (you changed it, or none was in), `to` goes under the first paragraph,
 * where compose puts it, and anything you wrote stays.
 */
export function swapComposeSignature(editor: Editor, from: string | null, to: string | null) {
  let found: { from: number; to: number } | null = null;
  if (from) {
    const wanted = squash(signatureBlockText(from));
    editor.state.doc.descendants((node, pos) => {
      if (found) return false;
      if (node.type.name === "paragraph" && squash(node.textContent) === wanted) {
        found = { from: pos, to: pos + node.nodeSize };
        return false;
      }
      return true;
    });
  }
  if (found) {
    if (to) editor.chain().insertContentAt(found, signatureBlockHtml(to)).run();
    else editor.chain().deleteRange(found).run();
    return;
  }
  if (!to) return;
  const afterFirst = editor.state.doc.firstChild?.nodeSize ?? 0;
  editor.chain().insertContentAt(afterFirst, signatureBlockHtml(to)).run();
}
