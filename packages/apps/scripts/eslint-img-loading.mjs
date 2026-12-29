/**
 * Suite image norm: every `<img>` says how it loads and decodes, so nothing blocks the main
 * thread or fetches before it is needed. `decoding="async"` always; `loading="lazy"` unless the
 * image must show at once (the file you opened, brand marks), which says `loading="eager"`.
 * A spread (`{...props}`) is trusted to carry them.
 */
const REQUIRED = ["loading", "decoding"];

const rule = {
  meta: {
    type: "suggestion",
    docs: { description: "Require loading and decoding on <img>" },
    schema: [],
    messages: {
      missing:
        '<img> needs {{names}}: decoding="async", and loading="lazy" (or "eager" where it must show at once).',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "img") return;
        if (node.attributes.some((attribute) => attribute.type === "JSXSpreadAttribute")) return;
        const present = new Set(
          node.attributes.map((attribute) => attribute.name && attribute.name.name),
        );
        const missing = REQUIRED.filter((name) => !present.has(name));
        if (missing.length > 0) {
          context.report({ node, messageId: "missing", data: { names: missing.join(" and ") } });
        }
      },
    };
  },
};

export const imgLoadingPlugin = { rules: { "img-loading": rule } };
