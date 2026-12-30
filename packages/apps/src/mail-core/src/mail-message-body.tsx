import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/button/src/button";
import { useConnectivity } from "@/hooks/use-connectivity";
import { splitMailHtmlQuote, splitMailTextQuote } from "@/mail-core/src/mail-quote";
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

/**
 * The text of a message. The earlier conversation it quotes folds away behind a small button:
 * the thread shows those messages itself.
 */
export function MailMessageBody({
  pending = false,
  paragraphs,
  html,
  remoteImages = "ask",
  L,
  images,
}: {
  /**
   * The body is not loaded yet, so `paragraphs` is only the server's preview: cut from the
   * first bytes of the message, it can be a sender's CSS. Quiet lines stand in until it loads;
   * offline it cannot load, so the preview shows after all, with a line that says why.
   */
  pending?: boolean;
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
  const split = useMemo(
    () =>
      html && L
        ? { html: splitMailHtmlQuote(html), text: null }
        : { html: null, text: splitMailTextQuote(paragraphs) },
    [html, L, paragraphs],
  );
  const [showQuoted, setShowQuoted] = useState(false);
  const { online } = useConnectivity();
  const folded = (split.html ?? split.text)?.folded ?? false;
  // The earlier conversation: Show history / Hide history, a real button, big enough to tap.
  const toggle =
    folded && L ? (
      <Button
        type="button"
        variant="ghost"
        size="md"
        className="mail-body__history-toggle"
        aria-expanded={showQuoted}
        label={showQuoted ? L.hideHistory : L.showHistory}
        trailingIcon={showQuoted ? <ChevronUp /> : <ChevronDown />}
        onClick={() => setShowQuoted((shown) => !shown)}
      />
    ) : null;

  if (pending && online) {
    return (
      <div className="mail-body__placeholder" aria-hidden>
        <span />
        <span />
        <span />
      </div>
    );
  }
  if (split.html && html && L) {
    return (
      <>
        <MailHtmlFrame
          html={showQuoted ? html : split.html.main}
          remoteImages={remoteImages}
          L={L}
          {...images}
        />
        {toggle}
      </>
    );
  }
  const shown = showQuoted || !split.text ? paragraphs : split.text.main;
  return (
    <div className="mail-body">
      {pending && L ? <p className="mail-body__offline">{L.bodyNeedsConnection}</p> : null}
      {shown.map((paragraph, index) => (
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
      {toggle}
    </div>
  );
}
