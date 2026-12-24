import { Fragment } from "react";
import type { MailRemoteImages } from "@/lib/mail-prefs";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailHtmlFrame, type MailHtmlFrameProps } from "@/mail-core/src/mail-html-frame";

type Block = { quote: boolean; lines: string[] };

/** Splits a paragraph into plain lines and quoted lines (those starting with `>`). */
function blocks(paragraph: string): Block[] {
  const result: Block[] = [];
  for (const raw of paragraph.split("\n")) {
    const quote = raw.trimStart().startsWith(">");
    const line = quote ? raw.trimStart().replace(/^>\s?/, "") : raw;
    const last = result[result.length - 1];
    if (last && last.quote === quote) last.lines.push(line);
    else result.push({ quote, lines: [line] });
  }
  return result;
}

/** The text of a message: paragraphs, with quoted earlier text set apart. */
export function MailMessageBody({
  paragraphs,
  html,
  remoteImages = "ask",
  L,
  images,
}: {
  paragraphs: readonly string[];
  /** Untrusted sender markup; shown in a sandboxed frame instead of the text. */
  html?: string;
  remoteImages?: MailRemoteImages;
  L?: MailUILabels;
  /**
   * The frame's image inputs: the signed remote images, the message, the sender and the list,
   * and the message's own `cid:` images with how to fetch one.
   */
  images?: Pick<
    MailHtmlFrameProps,
    "messageId" | "images" | "sender" | "imageSenders" | "inlineImages" | "inlineImageUrl"
  >;
}) {
  if (html && L) {
    return <MailHtmlFrame html={html} remoteImages={remoteImages} L={L} {...images} />;
  }
  return (
    <div className="mail-body">
      {paragraphs.map((paragraph, index) => (
        <Fragment key={index}>
          {blocks(paragraph).map((block, blockIndex) =>
            block.quote ? (
              <blockquote key={blockIndex} className="mail-body__quote">
                {block.lines.join("\n")}
              </blockquote>
            ) : (
              <p key={blockIndex} className="mail-body__paragraph">
                {block.lines.join("\n")}
              </p>
            ),
          )}
        </Fragment>
      ))}
    </div>
  );
}
