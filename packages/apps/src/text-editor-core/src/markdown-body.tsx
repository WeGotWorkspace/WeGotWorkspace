import { TextEditorSheet } from "./text-editor-sheet";
import { useTextEditor } from "./use-text-editor";

/**
 * Inline HTML in a body shows as text (thread comments, #2173): each `<`
 * outside a code span or fence becomes the markdown escape `\<`, so
 * `<img onerror=…>` is never parsed as a tag. Code already shows `<` as is. A `<https://…>`
 * autolink stays: it is no tag, and older messages stored links that way.
 */
export function escapeMarkdownHtml(body: string): string {
  return body
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : // An odd run of backslashes already escapes the `<`; an even run is literal backslashes.
          part.replace(/(\\*)<(?!(?:https?:\/\/|mailto:)[^\s<>]+>)/g, (match, slashes: string) =>
            slashes.length % 2 === 0 ? `${slashes}\\<` : match,
          ),
    )
    .join("");
}

/** A read-only markdown body: links open in a new tab, inline HTML optionally shows as text. */
export function MarkdownBody({
  content,
  htmlAsText = false,
}: {
  content: string;
  htmlAsText?: boolean;
}) {
  const editor = useTextEditor({
    content: htmlAsText ? escapeMarkdownHtml(content) : content,
    format: "markdown",
    editable: false,
    // A URL in a body is a link, and a rendered link opens (new tab).
    links: { linkify: true, openOnClick: true },
  });
  return <TextEditorSheet editor={editor} variant="inline" slashMenu={false} />;
}
