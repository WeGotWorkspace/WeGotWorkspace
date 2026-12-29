import { useEffect, useRef, useState } from "react";
import type { FileKind } from "@/lib/files/drive-models";
import { canBrowserPreviewImage } from "@/lib/files/file-name-utils";
import { kindIconLg } from "@/lib/files/file-kind-icons";
import { useFilePreviewMarkdownRenderer } from "@/lib/file-preview/file-preview-markdown-renderer";
import type { FilePreviewPayload } from "@/lib/file-preview/file-preview-types";
import { stripPreviewText } from "@/lib/file-preview/file-preview-utils";
import {
  FilePreviewTextPane,
  type FilePreviewTextPaneMode,
} from "@/file-preview/src/file-preview-text-pane";
import { cn } from "@/lib/utils";
import "@/file-preview/src/file-preview.css";

export type FilePreviewVariant = "tile" | "detail";

export type FilePreviewProps = {
  fileKind: FileKind;
  fileName: string;
  fileApiPath?: string;
  preview?: FilePreviewPayload;
  variant?: FilePreviewVariant;
  textMode?: FilePreviewTextPaneMode;
  mediaClassName?: string;
  fallbackClassName?: string;
  videoControls?: boolean;
};

function useLazyInView(rootRef: React.RefObject<HTMLElement | null>) {
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "100px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [inView, rootRef]);

  return inView;
}

function LazyTileDocsPreview({
  fileKind,
  fileName,
  fileApiPath,
  content,
  textMode,
  mediaClassName,
  fallbackClassName,
}: {
  fileKind: FileKind;
  fileName: string;
  fileApiPath?: string;
  content: string;
  textMode: FilePreviewTextPaneMode;
  mediaClassName?: string;
  fallbackClassName?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const inView = useLazyInView(rootRef);
  const MarkdownRenderer = useFilePreviewMarkdownRenderer();

  const fallbackText = stripPreviewText(content, fileName);
  const fallback = fallbackText ? (
    <FilePreviewTextPane content={fallbackText} mode={textMode} className={mediaClassName} />
  ) : (
    <span className={cn("file-preview__fallback", fallbackClassName)} aria-hidden="true">
      {kindIconLg[fileKind]}
    </span>
  );

  return (
    <div
      ref={rootRef}
      className={cn("file-preview__tile-docs-lazy", mediaClassName)}
      data-testid="file-preview-tile-docs-lazy"
      data-mounted={inView ? "true" : "false"}
    >
      {inView && MarkdownRenderer ? (
        <MarkdownRenderer
          fileName={fileName}
          fileApiPath={fileApiPath}
          content={content}
          variant="tile"
          className="file-preview__tile-docs"
          fallback={fallback}
        />
      ) : (
        fallback
      )}
    </div>
  );
}

export function FilePreview({
  fileKind,
  fileName,
  fileApiPath,
  preview,
  variant = "tile",
  textMode = "clamped",
  mediaClassName,
  fallbackClassName,
  videoControls = false,
}: FilePreviewProps) {
  const [failed, setFailed] = useState(false);
  const MarkdownRenderer = useFilePreviewMarkdownRenderer();

  useEffect(() => {
    setFailed(false);
  }, [fileKind, preview, fileName, variant]);

  const supportsInlineImage = fileKind !== "image" || canBrowserPreviewImage(fileName);

  const kindIconFallback = (
    <span className={cn("file-preview__fallback", fallbackClassName)} aria-hidden="true">
      {kindIconLg[fileKind]}
    </span>
  );

  if (preview?.kind === "docs") {
    // Empty docs body → same kind-icon tile treatment (not a blank white editor sheet).
    if (!preview.content.trim()) {
      return kindIconFallback;
    }

    if (variant === "tile") {
      return (
        <LazyTileDocsPreview
          fileKind={fileKind}
          fileName={fileName}
          fileApiPath={fileApiPath}
          content={preview.content}
          textMode={textMode}
          mediaClassName={mediaClassName}
          fallbackClassName={fallbackClassName}
        />
      );
    }

    const fallbackText = stripPreviewText(preview.content, fileName);
    const fallback = fallbackText ? (
      <FilePreviewTextPane content={fallbackText} mode={textMode} className={mediaClassName} />
    ) : (
      kindIconFallback
    );
    if (!MarkdownRenderer) return fallback;
    return (
      <MarkdownRenderer
        fileName={fileName}
        fileApiPath={fileApiPath}
        content={preview.content}
        className={mediaClassName}
        fallback={fallback}
      />
    );
  }

  if (preview?.kind === "text" && preview.content.trim()) {
    return (
      <FilePreviewTextPane content={preview.content} mode={textMode} className={mediaClassName} />
    );
  }

  const blobPreview = preview?.kind === "blob-url" ? preview : undefined;
  const blobUrl = blobPreview?.url;
  const canPreviewMedia =
    (fileKind === "image" || fileKind === "video") &&
    Boolean(blobUrl) &&
    !failed &&
    supportsInlineImage;

  if (!canPreviewMedia) {
    return kindIconFallback;
  }

  if (fileKind === "video") {
    return (
      <video
        src={blobUrl}
        className={mediaClassName}
        controls={videoControls}
        muted={!videoControls}
        playsInline
        preload="metadata"
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <img
      src={blobUrl}
      alt={fileName}
      // The file you opened: loads at once, decodes off the main thread.
      loading="eager"
      decoding="async"
      className={mediaClassName}
      width={blobPreview?.width}
      height={blobPreview?.height}
      onError={() => setFailed(true)}
      onLoad={(event) => {
        const img = event.currentTarget;
        if (img.naturalWidth === 0 || img.naturalHeight === 0) {
          setFailed(true);
        }
      }}
    />
  );
}
