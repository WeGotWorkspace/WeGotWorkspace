/**
 * Temporal comes from `src/lib/datetime/temporal.ts` only (#3264). That module hands out the
 * browser's built-in `Temporal` when there is one and the polyfill otherwise. A direct import
 * of `@js-temporal/polyfill` elsewhere would bring back the slow path in Chromium and Firefox,
 * and mix polyfill objects with native ones, which throws.
 */
const POLYFILL = /^@js-temporal\/polyfill(\/.*)?$/;

const rule = {
  meta: {
    type: "problem",
    docs: { description: "Import Temporal from @/lib/datetime/temporal, not the polyfill" },
    schema: [],
    messages: {
      direct:
        'Import Temporal from "@/lib/datetime/temporal", not "{{source}}": it uses the browser\'s built-in Temporal when there is one (#3264).',
    },
  },
  create(context) {
    /** @param {{ type: string, value?: unknown } | null | undefined} source */
    function check(source) {
      if (
        source?.type === "Literal" &&
        typeof source.value === "string" &&
        POLYFILL.test(source.value)
      ) {
        context.report({ node: source, messageId: "direct", data: { source: source.value } });
      }
    }
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
    };
  },
};

export const temporalImportRule = rule;
export const temporalImportPlugin = { rules: { "no-polyfill-import": rule } };
