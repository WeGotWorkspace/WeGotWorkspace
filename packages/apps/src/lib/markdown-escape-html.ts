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
