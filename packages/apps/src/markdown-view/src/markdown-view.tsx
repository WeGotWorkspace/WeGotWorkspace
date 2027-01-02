import { clsx } from "clsx";
import type { ReactNode } from "react";
import {
  markdownMarksEqual,
  type MarkdownBlock,
  type MarkdownInline,
  type MarkdownMark,
} from "@/markdown-view/src/markdown-view-model";
import "@/markdown-view/src/markdown-view.css";

/**
 * What a reader adds to one link (chat: the site icon before a previewed link, the file name
 * before a file link). The read-only editor drew these as decorations: a widget at the start
 * of the link, and a class on each piece of its text.
 */
export type MarkdownLinkDecoration = {
  leading: ReactNode;
  textClassName: string;
  textAttributes?: Record<string, string>;
};

export type MarkdownLinkDecorator = (href: string) => MarkdownLinkDecoration | null;

/** Same attributes as the editor's link mark (`text-editor-extensions.ts`). */
const LINK_TARGET = "_blank";
const LINK_REL = "noopener noreferrer nofollow";

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

/** The editor's class on a block after a heading (`text-editor-after-heading.ts`). */
const AFTER_HEADING_CLASS = "text-editor-after-heading";
/** The editor's class on the document's first block (`text-editor-after-heading.ts`). */
const FIRST_BLOCK_CLASS = "text-editor-first-block";

/**
 * A Markdown document drawn as the read-only editor draws it (same elements, same classes on
 * the root), without an editor. Build `blocks` with `parseMarkdownDocument`.
 */
export function MarkdownView({
  blocks,
  decorateLink,
  className,
}: {
  blocks: readonly MarkdownBlock[];
  decorateLink?: MarkdownLinkDecorator;
  className?: string;
}) {
  return (
    <div className={clsx("markdown-view text-editor-prose", className)}>
      {renderBlocks(blocks, decorateLink, true)}
    </div>
  );
}

function renderBlocks(
  blocks: readonly MarkdownBlock[],
  decorate: MarkdownLinkDecorator | undefined,
  top = false,
): ReactNode[] {
  return blocks.map((block, index) =>
    renderBlock(
      block,
      index,
      decorate,
      top && index === 0
        ? FIRST_BLOCK_CLASS
        : blocks[index - 1]?.kind === "heading" && block.kind !== "heading"
          ? AFTER_HEADING_CLASS
          : undefined,
    ),
  );
}

function renderBlock(
  block: MarkdownBlock,
  key: number,
  decorate: MarkdownLinkDecorator | undefined,
  /** The editor's decoration class on this block, if any. */
  after: string | undefined,
): ReactNode {
  switch (block.kind) {
    case "paragraph":
      return (
        <p key={key} className={after}>
          {renderTextblock(block.content, decorate)}
        </p>
      );
    case "heading": {
      const Tag = HEADINGS[block.level - 1] ?? "h6";
      return (
        <Tag key={key} className={after}>
          {renderTextblock(block.content, decorate)}
        </Tag>
      );
    }
    case "codeBlock":
      return (
        <pre key={key} className={after}>
          <code className={block.language ? `language-${block.language}` : undefined}>
            {block.text}
            {/* The editor shows an empty last line of code with an extra break. */}
            {block.text === "" || block.text.endsWith("\n") ? <br /> : null}
          </code>
        </pre>
      );
    case "blockquote":
      return (
        <blockquote key={key} className={after}>
          {renderBlocks(block.content, decorate)}
        </blockquote>
      );
    case "bulletList":
    case "orderedList": {
      const items = block.items.map((item, index) => (
        <li key={index}>{renderBlocks(item, decorate)}</li>
      ));
      const tight = block.tight ? { "data-tight": "true" as const } : undefined;
      const className = clsx(block.tight && "tight", after) || undefined;
      if (block.kind === "bulletList") {
        return (
          <ul key={key} className={className} {...tight}>
            {items}
          </ul>
        );
      }
      return (
        <ol
          key={key}
          className={className}
          {...tight}
          start={block.start === 1 ? undefined : block.start}
        >
          {items}
        </ol>
      );
    }
  }
}

/**
 * A paragraph's or heading's content. Like the editor, an empty one or one that ends in a
 * line break gets one more break, so the line keeps its height.
 */
function renderTextblock(
  content: readonly MarkdownInline[],
  decorate: MarkdownLinkDecorator | undefined,
): ReactNode[] {
  const nodes = renderInline(content, 0, decorate, null);
  const last = content.at(-1);
  if (!last || last.kind === "break") nodes.push(<br key="end" />);
  return nodes;
}

/**
 * Inline content whose first `depth` marks are shared, grouped as ProseMirror does: a run of
 * pieces with the same next mark shares one element.
 */
function renderInline(
  content: readonly MarkdownInline[],
  depth: number,
  decorate: MarkdownLinkDecorator | undefined,
  linkDecoration: MarkdownLinkDecoration | null,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  while (index < content.length) {
    const piece = content[index]!;
    const mark = piece.marks[depth];
    if (!mark) {
      nodes.push(renderLeaf(piece, index, linkDecoration));
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < content.length) {
      const next = content[end]!.marks[depth];
      if (!next || !markdownMarksEqual(next, mark)) break;
      end += 1;
    }
    const run = content.slice(index, end);
    nodes.push(renderMark(mark, run, depth, index, decorate, linkDecoration));
    index = end;
  }
  return nodes;
}

function renderLeaf(
  piece: MarkdownInline,
  key: number,
  linkDecoration: MarkdownLinkDecoration | null,
): ReactNode {
  if (piece.kind === "break") return <br key={key} />;
  if (!linkDecoration) return piece.text;
  return (
    <span key={key} className={linkDecoration.textClassName} {...linkDecoration.textAttributes}>
      {piece.text}
    </span>
  );
}

function renderMark(
  mark: MarkdownMark,
  run: readonly MarkdownInline[],
  depth: number,
  key: number,
  decorate: MarkdownLinkDecorator | undefined,
  linkDecoration: MarkdownLinkDecoration | null,
): ReactNode {
  if (mark.type === "link") {
    const decoration = decorate?.(mark.href) ?? null;
    return (
      <a
        key={key}
        target={LINK_TARGET}
        rel={LINK_REL}
        href={mark.href}
        title={mark.title ?? undefined}
      >
        {decoration ? decoration.leading : null}
        {renderInline(run, depth + 1, decorate, decoration)}
      </a>
    );
  }
  const children = renderInline(run, depth + 1, decorate, linkDecoration);
  switch (mark.type) {
    case "bold":
      return <strong key={key}>{children}</strong>;
    case "code":
      return <code key={key}>{children}</code>;
    case "italic":
      return <em key={key}>{children}</em>;
    case "strike":
      return <s key={key}>{children}</s>;
    case "underline":
      return <u key={key}>{children}</u>;
    case "highlight":
      return <mark key={key}>{children}</mark>;
  }
}

/** `TextEditorSheet` with `variant="inline"`, read-only, without an editor. */
export function MarkdownViewSheet({
  blocks,
  decorateLink,
}: {
  blocks: readonly MarkdownBlock[];
  decorateLink?: MarkdownLinkDecorator;
}) {
  return (
    <div className="text-editor-sheet text-editor-sheet--inline">
      <div>
        <MarkdownView blocks={blocks} decorateLink={decorateLink} />
      </div>
    </div>
  );
}
