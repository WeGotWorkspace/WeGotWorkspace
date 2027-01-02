/** Fallback accessible name for an editable editor with no `ariaLabel` or placeholder. */
export const TEXT_EDITOR_DEFAULT_ARIA_LABEL = "Text editor";

/**
 * No Tailwind `focus:outline-none`: it sets a custom property on focus, and a custom property
 * on the root restyles every element of the document (a third of a second on a long Doc).
 * `.text-editor-prose:focus` in `text-editor.css` drops the outline.
 */
const TEXT_EDITOR_ROOT_CLASS = "text-editor-prose";

/**
 * Attributes for the ProseMirror root (`editorProps.attributes`).
 *
 * TipTap adds `role="textbox"` when the view is created, but any later `setOptions`
 * (`setEditable`, option updates from `useEditor`) replaces the attributes wholesale, so
 * the role is set here explicitly. Editable editors are a named multi-line textbox;
 * read-only renders (chat bodies, previews) get no textbox role and read as content.
 */
export function textEditorRootAttributes({
  editable,
  ariaLabel,
  spellcheck,
}: {
  editable: boolean;
  ariaLabel?: string;
  /** Left to the browser when unset; `false` turns its spell checker off for this editor. */
  spellcheck?: boolean;
}): Record<string, string> {
  const spell: Record<string, string> =
    spellcheck === undefined ? {} : { spellcheck: String(spellcheck) };
  if (!editable) return { class: TEXT_EDITOR_ROOT_CLASS, role: "", ...spell };
  return {
    class: TEXT_EDITOR_ROOT_CLASS,
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": ariaLabel?.trim() || TEXT_EDITOR_DEFAULT_ARIA_LABEL,
    ...spell,
  };
}
