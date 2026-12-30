import { useState, type CSSProperties } from "react";
import { HardDrive } from "lucide-react";
import type { DriveFile } from "@/lib/files/drive-models";
import { canBrowserPreviewImage } from "@/lib/files/file-name-utils";
import { driveFileAvatarVariant } from "@/drive-core/src/drive-file-avatar-variant";
import { kindIcon } from "@/lib/files/file-kind-icons";
import { isDrivePickerRootFile } from "@/drive-core/src/drive-folder-picker-utils";
import type { FilePreviewPayload } from "@/lib/file-preview/file-preview-types";
import { driveFolderIcon, useProjectFolders } from "@/drive-core/src/drive-project-folder";
import { cn } from "@/lib/utils";
import { workspaceAppIconUiSrc } from "@/lib/workspace-app-icons";
import "@/drive-core/src/drive-file-avatar.css";

/**
 * The square at the start of a grid tile (suite file norm). An image shows its
 * thumbnail; any other file shows its extension on that extension's own colour;
 * a folder shows the folder (or drive) icon on a quiet wash.
 */
export function DriveFileAvatar({
  file,
  preview,
  size = "md",
}: {
  file: DriveFile;
  preview?: FilePreviewPayload;
  /** `sm` for list rows; `md` for grid tiles. */
  size?: "sm" | "md";
}) {
  const sizeClass = size === "sm" ? "drive-file-avatar--sm" : undefined;
  const [failed, setFailed] = useState(false);
  const projectFolders = useProjectFolders();

  if (file.kind === "folder") {
    const project = isDrivePickerRootFile(file) ? null : projectFolders.projectOfFolder(file);
    const Icon = isDrivePickerRootFile(file) ? HardDrive : driveFolderIcon(project !== null);
    return (
      <span
        className={cn(
          "drive-file-avatar drive-file-avatar--folder",
          project && "drive-file-avatar--project",
          sizeClass,
        )}
        style={
          project?.color ? ({ "--project-mark-color": project.color } as CSSProperties) : undefined
        }
        aria-hidden="true"
      >
        <Icon className="drive-folder-tile__icon" />
      </span>
    );
  }

  const thumbnailUrl =
    file.kind === "image" &&
    preview?.kind === "blob-url" &&
    !failed &&
    canBrowserPreviewImage(file.title)
      ? preview.url
      : null;

  if (thumbnailUrl) {
    return (
      <span
        className={cn("drive-file-avatar drive-file-avatar--thumbnail", sizeClass)}
        aria-hidden="true"
      >
        <img
          src={thumbnailUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }

  const variant = driveFileAvatarVariant(file.title, file.kind);
  if (variant.type === "app") {
    return (
      <span
        className={cn("drive-file-avatar drive-file-avatar--app", sizeClass)}
        data-app={variant.app}
        aria-hidden="true"
      >
        <img
          src={workspaceAppIconUiSrc(variant.app)}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
        />
      </span>
    );
  }

  if (variant.type === "kind") {
    return (
      <span
        className={cn("drive-file-avatar drive-file-avatar--kind", sizeClass)}
        aria-hidden="true"
      >
        {kindIcon[variant.kind]}
      </span>
    );
  }

  return (
    <span
      className={cn(
        "drive-file-avatar drive-file-avatar--extension",
        variant.long && "drive-file-avatar--long",
        sizeClass,
      )}
      style={{ "--file-avatar-hue": variant.hue } as CSSProperties}
      data-extension={variant.extension}
      aria-hidden="true"
    >
      {variant.label}
    </span>
  );
}
