import { useState } from "react";
import { Link2 } from "lucide-react";
import { DialogCloseButton } from "@/ui/dialog-close-button";
import { FilePreview } from "@/file-preview/src/file-preview";
import { DocsFilePreview } from "@/docs-core/src/docs-file-preview";
import type { ChatLinkPreview as ChatLinkPreviewModel } from "@/lib/models/chat-types";
import { chatFileKindFromName } from "@/chat-ui/src/chat-file-kind";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import { chatPreviewHost, isChatPreviewWebUrl } from "@/chat-ui/src/chat-link-preview-url";
import { cn } from "@/lib/utils";
import "@/file-preview/src/file-preview.css";
import "@/docs-core/src/docs-file-preview.css";
import "@/chat-ui/src/chat-link-preview.css";

export type ChatLinkPreviewProps = {
  /** A link without a preview shows no card: the link in the text is enough. */
  preview: ChatLinkPreviewModel;
  /** Composer only: drops the card before sending. */
  onRemove?: () => void;
  className?: string;
};

function PreviewThumb({ preview }: { preview: ChatLinkPreviewModel }) {
  const fileName = preview.title ?? preview.url;
  const fileKind = chatFileKindFromName(fileName);

  if (preview.kind === "internal-docs" && preview.content) {
    return (
      <DocsFilePreview
        fileName={fileName.endsWith(".md") ? fileName : `${fileName}.md`}
        content={preview.content}
        variant="tile"
        fallback={
          <FilePreview
            fileKind="doc"
            fileName={fileName}
            variant="tile"
            fallbackClassName="size-10"
          />
        }
      />
    );
  }

  if (preview.kind === "internal-docs") {
    return <FilePreview fileKind="doc" fileName={fileName} variant="tile" />;
  }

  if (preview.kind === "internal-file") {
    return <FilePreview fileKind={fileKind} fileName={fileName} variant="tile" />;
  }

  return null;
}

/** The site icon from our own origin; the neutral link glyph when there is none or it breaks. */
export function ChatLinkPreviewIcon({ src, className }: { src?: string; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return <Link2 className={cn("chat-link-preview__icon", className)} aria-hidden />;
  }
  return (
    <img
      className={cn("chat-link-preview__icon", className)}
      src={src}
      alt=""
      decoding="async"
      onError={() => setBroken(true)}
    />
  );
}

function ExternalPreview({ preview, onRemove, className }: ChatLinkPreviewProps) {
  const [imageBroken, setImageBroken] = useState(false);
  const host = chatPreviewHost(preview.url);
  const title = preview.title?.trim() || preview.url;
  // A live image without `src` is still being read with the session (or is gone).
  const image = imageBroken || !preview.image?.src ? undefined : preview.image;

  return (
    <article
      className={cn("chat-link-preview chat-link-preview--external", className)}
      data-kind="external"
      data-removable={onRemove ? "true" : undefined}
    >
      <div className="chat-link-preview__body">
        {/* The real domain, never og:site_name: the outside site cannot rename itself here. */}
        <p className="chat-link-preview__domain">
          <ChatLinkPreviewIcon src={preview.iconSrc} />
          <span className="chat-link-preview__domain-text">{host}</span>
        </p>
        <a
          className="chat-link-preview__title"
          href={preview.url}
          target="_blank"
          rel="noreferrer noopener"
        >
          {title}
        </a>
        {preview.description ? (
          <p className="chat-link-preview__description">{preview.description}</p>
        ) : null}
      </div>
      {image ? (
        <img
          className="chat-link-preview__image"
          src={image.src}
          width={image.width}
          height={image.height}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImageBroken(true)}
        />
      ) : null}
      {onRemove ? (
        <DialogCloseButton
          className="chat-link-preview__remove"
          label={`${chatUiLabels.removeLinkPreview} ${title}`}
          size="xs"
          variant="ghost"
          onClick={onRemove}
        />
      ) : null}
    </article>
  );
}

export function ChatLinkPreview({ preview, onRemove, className }: ChatLinkPreviewProps) {
  if (preview.kind === "external") {
    // Never a card (and so never an href) for anything but a plain web link.
    if (!isChatPreviewWebUrl(preview.url)) return null;
    return <ExternalPreview preview={preview} onRemove={onRemove} className={className} />;
  }

  return (
    <article className={cn("chat-link-preview", className)} data-kind={preview.kind}>
      <div className="chat-link-preview__thumb">
        <PreviewThumb preview={preview} />
      </div>
      <div className="chat-link-preview__body">
        {preview.siteName ? <p className="chat-link-preview__site">{preview.siteName}</p> : null}
        <p className="chat-link-preview__title">{preview.title ?? preview.url}</p>
        {preview.description ? (
          <p className="chat-link-preview__description">{preview.description}</p>
        ) : null}
        <a
          className="chat-link-preview__link"
          href={preview.url}
          target="_blank"
          rel="noreferrer noopener"
        >
          {preview.url}
        </a>
      </div>
    </article>
  );
}
