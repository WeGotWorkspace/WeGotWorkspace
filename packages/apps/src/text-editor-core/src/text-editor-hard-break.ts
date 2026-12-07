import HardBreak from "@tiptap/extension-hard-break";

type BreakNode = { type: unknown };
type BreakParent = { childCount: number; child: (index: number) => BreakNode };
type BreakState = { write: (text: string) => void; inTable?: boolean };

/**
 * Soft newline (Shift+Enter) that survives the Markdown round trip.
 *
 * tiptap-markdown drops a break that has only breaks after it, so a line that ends in a break
 * (or a run of them) lost its height on the next load and the lines below moved up. A break
 * with text after it is `\` + newline. A break at the very end of a block, which `\` cannot
 * express (it reads back as a literal backslash), is `<br>` where the editor reads inline HTML
 * (`html`) and is dropped where it does not. A break inside a table cell is `<br>` with `html`, and
 * without it a space (or nothing at the end of the cell), so the row stays on one line.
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
            if (state.inTable || trailing) {
              if (options.html) state.write("<br>");
              else if (state.inTable && !trailing) state.write(" ");
              return;
            }
            state.write("\\\n");
          },
          parse: {},
        },
      };
    },
  });
}
