import type { FileKind } from "@/lib/files/drive-models";
import { extensionFromFileName } from "@/lib/files/file-name-utils";
import { fileAppIconFor } from "@/lib/files/file-home-kind";
import { extensionAvatarLabel, extensionHue } from "@/drive-core/src/drive-file-avatar-label";

/** What the avatar of a (non-folder, no-thumbnail) file shows. One answer for every surface. */
export type DriveFileAvatarVariant =
  | { type: "app"; app: "docs" | "sheets" }
  | { type: "kind"; kind: FileKind }
  | { type: "extension"; extension: string; label: string; hue: number; long: boolean };

/**
 * A file an app of the suite opens shows that app's icon (Docs, Sheets); a file with an
 * extension shows it on the extension's own colour; any other file shows its kind icon.
 * `DriveFileAvatar` (React) and the chat's inline file link (DOM) both draw from this.
 */
export function driveFileAvatarVariant(title: string, kind: FileKind): DriveFileAvatarVariant {
  const app = fileAppIconFor(title);
  if (app) return { type: "app", app };
  const label = extensionAvatarLabel(title);
  if (!label) return { type: "kind", kind };
  const extension = extensionFromFileName(title);
  return {
    type: "extension",
    extension,
    label,
    hue: extensionHue(extension),
    long: label.length > 3,
  };
}
