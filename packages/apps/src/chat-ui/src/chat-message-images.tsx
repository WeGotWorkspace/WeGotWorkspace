import { createContext, useContext, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff, ZoomIn } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import { fetchFileContentByNodeId } from "@/lib/api/wgw/file-content";
import { pendingChatImage } from "@/lib/chat/pending-chat-images";
import type { ChatAttachment, ChatImageLoader } from "@/lib/models/chat-types";
import "@/chat-ui/src/chat-images.css";

/** The grid shows this many tiles; the last one says how many more there are. */
const GRID_TILES = 4;

const ChatImageLoaderContext = createContext<ChatImageLoader>(fetchFileContentByNodeId);

/** Where chat images are read from: the authenticated content read unless a story or test says otherwise. */
export const ChatImageLoaderProvider = ChatImageLoaderContext.Provider;

type LoadedImage = { status: "loading" } | { status: "ready"; url: string } | { status: "failed" };

/** Reads one image into a blob URL, revoked when the tile goes away. */
function useChatImageUrl({ nodeId, blobId }: ChatAttachment): LoadedImage {
  const load = useContext(ChatImageLoaderContext);
  const [state, setState] = useState<LoadedImage>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    let url: string | null = null;
    setState({ status: "loading" });
    // The sender's own image before the server stored it: read from the file in this tab.
    const pending = nodeId ? undefined : pendingChatImage(blobId);
    (pending ? Promise.resolve(pending) : load(nodeId, controller.signal)).then(
      (blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setState({ status: "ready", url });
      },
      () => {
        if (!controller.signal.aborted) setState({ status: "failed" });
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [load, nodeId, blobId]);
  return state;
}

/** A stable key: the node once stored, the upload before that. */
function attachmentKey(attachment: ChatAttachment): string {
  return attachment.nodeId || attachment.blobId || attachment.name;
}

function ChatImageTile({
  attachment,
  more,
  onOpen,
}: {
  attachment: ChatAttachment;
  /** Images past the grid; the tile then shows "+N" over itself. */
  more: number;
  onOpen: () => void;
}) {
  const image = useChatImageUrl(attachment);
  if (image.status === "failed") {
    return (
      <div
        className="chat-message-images__tile chat-message-images__unavailable"
        role="img"
        aria-label={chatUiLabels.imageUnavailable}
      >
        <ImageOff aria-hidden />
        <span>{chatUiLabels.imageUnavailable}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="chat-message-images__tile"
      data-loading={image.status === "loading" ? "true" : undefined}
      aria-label={chatUiLabels.imageOpen(attachment.name)}
      onClick={onOpen}
      disabled={image.status !== "ready"}
    >
      {image.status === "ready" ? (
        <img
          className="chat-message-images__img"
          src={image.url}
          alt={attachment.name}
          loading="lazy"
          decoding="async"
        />
      ) : null}
      {image.status === "ready" && more === 0 ? (
        <span className="chat-message-images__zoom" aria-hidden>
          <ZoomIn />
        </span>
      ) : null}
      {more > 0 ? (
        <span className="chat-message-images__more" aria-hidden>
          {chatUiLabels.imageMore(more)}
        </span>
      ) : null}
    </button>
  );
}

function ChatImageViewer({
  attachments,
  index,
  onIndexChange,
  onClose,
}: {
  attachments: readonly ChatAttachment[];
  index: number | null;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const attachment = index === null ? null : (attachments[index] ?? null);
  const many = attachments.length > 1;
  const step = (delta: number) => {
    if (index === null) return;
    onIndexChange((index + delta + attachments.length) % attachments.length);
  };
  return (
    <Dialog open={attachment !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        className="chat-image-viewer"
        aria-describedby={undefined}
        // Land on Close, not on Previous (whose tooltip would pop up over the picture).
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement)
            .querySelector<HTMLElement>(".dialog-close-button")
            ?.focus();
        }}
        onKeyDown={(event) => {
          if (!many) return;
          if (event.key === "ArrowRight") step(1);
          else if (event.key === "ArrowLeft") step(-1);
        }}
      >
        {/* The picture speaks for itself: its name is for screen readers only. */}
        <DialogTitle className="sr-only">
          {attachment?.name ?? chatUiLabels.imageViewer}
        </DialogTitle>
        {many && index !== null ? (
          <span className="chat-image-viewer__count">
            {chatUiLabels.imageCount(index + 1, attachments.length)}
          </span>
        ) : null}
        {/* The surface spans the screen: a click beside the picture closes, like on the backdrop. */}
        <div
          className="chat-image-viewer__stage"
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          {attachment ? (
            <ChatImageViewerBody key={attachmentKey(attachment)} attachment={attachment} />
          ) : null}
          {many ? (
            <>
              <IconButton
                className="chat-image-viewer__nav chat-image-viewer__nav--prev"
                label={chatUiLabels.imagePrevious}
                icon={<ChevronLeft />}
                variant="outline"
                onClick={() => step(-1)}
              />
              <IconButton
                className="chat-image-viewer__nav chat-image-viewer__nav--next"
                label={chatUiLabels.imageNext}
                icon={<ChevronRight />}
                variant="outline"
                onClick={() => step(1)}
              />
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ChatImageViewerBody({ attachment }: { attachment: ChatAttachment }) {
  const image = useChatImageUrl(attachment);
  if (image.status === "failed") {
    return <p className="chat-image-viewer__unavailable">{chatUiLabels.imageUnavailable}</p>;
  }
  return image.status === "ready" ? (
    <img
      className="chat-image-viewer__img"
      src={image.url}
      alt={attachment.name}
      loading="eager"
      decoding="async"
    />
  ) : (
    <div className="chat-image-viewer__loading" aria-busy="true" />
  );
}

/** The images of one message, above its caption. */
export function ChatMessageImages({ attachments }: { attachments: readonly ChatAttachment[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (attachments.length === 0) return null;
  const shown = attachments.slice(0, GRID_TILES);
  const more = attachments.length - shown.length;
  return (
    <>
      <div className="chat-message-images" data-count={Math.min(attachments.length, GRID_TILES)}>
        {shown.map((attachment, index) => (
          <ChatImageTile
            key={attachmentKey(attachment)}
            attachment={attachment}
            more={index === shown.length - 1 ? more : 0}
            onOpen={() => setOpen(index)}
          />
        ))}
      </div>
      <ChatImageViewer
        attachments={attachments}
        index={open}
        onIndexChange={setOpen}
        onClose={() => setOpen(null)}
      />
    </>
  );
}
