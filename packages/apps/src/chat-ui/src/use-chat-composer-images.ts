import { useCallback, useEffect, useRef, useState } from "react";
import { downscaleImage } from "@/lib/files/image-downscale";
import type { ChatAttachment, ChatImageUploader } from "@/lib/models/chat-types";

/** The server keeps these; anything else (SVG included) is refused there too. */
export const CHAT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

/** One message carries at most this many images (the API caps it too). */
export const CHAT_IMAGES_MAX = 10;

export type ChatComposerImageStatus = "uploading" | "ready" | "failed";

export type ChatComposerImage = {
  key: string;
  file: File;
  /** Local object URL for the thumbnail; revoked when the image leaves the composer. */
  previewUrl: string;
  status: ChatComposerImageStatus;
  attachment?: ChatAttachment;
};

export type ChatComposerImagesState = {
  images: readonly ChatComposerImage[];
  /** Adds the image files among `files`; answers how many were left out. */
  add: (files: Iterable<File>) => { skipped: number };
  remove: (key: string) => void;
  retry: (key: string) => void;
  /** Empties the tray after a send. The uploads are done, so nothing is aborted. */
  clear: () => void;
  /** Every image has uploaded: the message may be sent. */
  ready: boolean;
  attachments: ChatAttachment[];
};

export function isChatImageFile(file: File): boolean {
  return (CHAT_IMAGE_TYPES as readonly string[]).includes(file.type.toLowerCase());
}

/** Image files from a paste or drop (`DataTransfer`), in order. */
export function chatImageFilesFromTransfer(transfer: DataTransfer | null): File[] {
  if (!transfer) return [];
  return Array.from(transfer.files).filter(isChatImageFile);
}

let nextKey = 0;

/**
 * The images waiting in a composer. Each one is made fit to send
 * ({@link downscaleImage}) and uploads as soon as it is added, so a send only
 * carries ids; removing one aborts its upload.
 */
export function useChatComposerImages(
  upload?: ChatImageUploader,
  /** Drive files already in the composer; they share the cap of {@link CHAT_IMAGES_MAX}. */
  reserved: () => number = () => 0,
): ChatComposerImagesState {
  const reservedRef = useRef(reserved);
  reservedRef.current = reserved;
  const [images, setImages] = useState<ChatComposerImage[]>([]);
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const controllersRef = useRef(new Map<string, AbortController>());
  const uploadRef = useRef(upload);
  uploadRef.current = upload;

  const patch = useCallback((key: string, next: Partial<ChatComposerImage>) => {
    setImages((current) => current.map((row) => (row.key === key ? { ...row, ...next } : row)));
  }, []);

  const start = useCallback(
    (key: string, file: File) => {
      const run = uploadRef.current;
      if (!run) {
        patch(key, { status: "failed" });
        return;
      }
      const controller = new AbortController();
      controllersRef.current.set(key, controller);
      // Sent at screen size, upright and without camera metadata (location included).
      downscaleImage(file)
        .then((prepared) => {
          controller.signal.throwIfAborted();
          return run(prepared, { signal: controller.signal });
        })
        .then(
          (attachment) => {
            if (controller.signal.aborted) return;
            patch(key, { status: "ready", attachment });
          },
          () => {
            if (controller.signal.aborted) return;
            patch(key, { status: "failed" });
          },
        )
        .finally(() => {
          if (controllersRef.current.get(key) === controller) controllersRef.current.delete(key);
        });
    },
    [patch],
  );

  const add = useCallback(
    (files: Iterable<File>) => {
      const all = Array.from(files);
      const room = CHAT_IMAGES_MAX - imagesRef.current.length - reservedRef.current();
      const accepted = all.filter(isChatImageFile).slice(0, Math.max(0, room));
      const added = accepted.map<ChatComposerImage>((file) => ({
        key: `chat-image-${++nextKey}`,
        file,
        previewUrl: URL.createObjectURL(file),
        status: "uploading",
      }));
      if (added.length > 0) {
        imagesRef.current = [...imagesRef.current, ...added];
        setImages(imagesRef.current);
        for (const row of added) start(row.key, row.file);
      }
      return { skipped: all.length - accepted.length };
    },
    [start],
  );

  const remove = useCallback((key: string) => {
    controllersRef.current.get(key)?.abort();
    controllersRef.current.delete(key);
    const row = imagesRef.current.find((image) => image.key === key);
    if (row) URL.revokeObjectURL(row.previewUrl);
    imagesRef.current = imagesRef.current.filter((image) => image.key !== key);
    setImages(imagesRef.current);
  }, []);

  const retry = useCallback(
    (key: string) => {
      const row = imagesRef.current.find((image) => image.key === key);
      if (!row || row.status !== "failed") return;
      patch(key, { status: "uploading" });
      start(key, row.file);
    },
    [patch, start],
  );

  const clear = useCallback(() => {
    for (const row of imagesRef.current) URL.revokeObjectURL(row.previewUrl);
    imagesRef.current = [];
    setImages([]);
  }, []);

  useEffect(
    () => () => {
      for (const controller of controllersRef.current.values()) controller.abort();
      controllersRef.current.clear();
      for (const row of imagesRef.current) URL.revokeObjectURL(row.previewUrl);
    },
    [],
  );

  const attachments = images.flatMap((row) => (row.attachment ? [row.attachment] : []));
  return {
    images,
    add,
    remove,
    retry,
    clear,
    ready: images.every((row) => row.status === "ready"),
    attachments,
  };
}
