import { CircleAlert, LoaderCircle, RotateCcw, X } from "lucide-react";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import type { ChatComposerImage } from "@/chat-ui/src/use-chat-composer-images";
import "@/chat-ui/src/chat-images.css";

export type ChatComposerImageTrayProps = {
  images: readonly ChatComposerImage[];
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
};

/** Thumbnails above the text: each one uploads on its own and can be removed. */
export function ChatComposerImageTray({ images, onRemove, onRetry }: ChatComposerImageTrayProps) {
  if (images.length === 0) return null;
  return (
    <ul className="chat-composer-images" aria-label={chatUiLabels.addImage}>
      {images.map((image) => (
        <li
          key={image.key}
          className="chat-composer-images__item"
          data-status={image.status}
          title={image.file.name}
        >
          <img
            className="chat-composer-images__thumb"
            src={image.previewUrl}
            alt={image.file.name}
            loading="lazy"
            decoding="async"
            // A file the browser cannot draw would show its name as broken-image text.
            onError={(event) => {
              event.currentTarget.hidden = true;
            }}
          />
          {image.status === "uploading" ? (
            <span className="chat-composer-images__state" role="status">
              <LoaderCircle className="chat-composer-images__spinner" aria-hidden />
              <span className="sr-only">{chatUiLabels.imageUploading}</span>
            </span>
          ) : null}
          {image.status === "failed" ? (
            <button
              type="button"
              className="chat-composer-images__state chat-composer-images__retry"
              onClick={() => onRetry(image.key)}
              title={chatUiLabels.imageFailed}
            >
              <CircleAlert className="chat-composer-images__failed-icon" aria-hidden />
              <RotateCcw className="chat-composer-images__retry-icon" aria-hidden />
              <span className="sr-only">
                {chatUiLabels.imageFailed}. {chatUiLabels.retryImage}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className="chat-composer-images__remove"
            aria-label={`${chatUiLabels.removeImage} ${image.file.name}`}
            onClick={() => onRemove(image.key)}
          >
            <X aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
