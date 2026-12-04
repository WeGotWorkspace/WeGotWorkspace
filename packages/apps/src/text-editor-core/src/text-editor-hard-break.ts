import HardBreak from "@tiptap/extension-hard-break";

type BreakNode = { type: unknown };
type BreakParent = { childCount: number; child: (index: number) => BreakNode };
type BreakState = { write: (text: string) => void; inTable?: boolean };

/**
 * Soft newline (Shift+Enter) that survives the Markdown round trip.
 *
 * tiptap-markdown writes only the last break of a run and none at the end of a block, so a
 * line that ends in a break, or two breaks in a row (a blank line inside a paragraph), lost
 * their height on the next load and the lines below moved up. Every break now gets its own
 * `\` + newline; a break at the very end of a block, which `\` cannot express (it reads back
 * as a literal backslash), is `<br>` where the editor reads inline HTML (`html`) and is
 * dropped where it does not.
 */
export function createHardBreak(options: { html: boolean }) {
  return HardBreak.extend({
    addStorage() {
      return {
        markdown: {
          serialize(state: BreakState, node: BreakNode, parent: BreakParent, index: number) {
            let trailing = true;
            for (let i = index + 1; i < parent.childCount; i++) {
              if (parent.child(i).type !== node.type) {
                trailing = false;
                break;
              }
            }
            if (state.inTable || (trailing && options.html)) {
              state.write("<br>");
              return;
            }
            if (!trailing) state.write("\\\n");
          },
          parse: {},
        },
      };
    },
  });
}
