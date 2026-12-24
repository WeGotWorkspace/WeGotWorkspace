import { useCallback, useState } from "react";
import { resolveCreateMarkdownDialogDefaults } from "@/drive-core/src/drive-create-markdown-dialog-utils";
import type { DriveFile, ViewKey } from "@/lib/files/drive-models";

export type DriveNewFileKind = "document" | "spreadsheet";

/**
 * The "New document" / "New spreadsheet" dialog's state: which file it makes (a `.md` for
 * Docs or an empty `.ycsv` that Sheets opens as a new spreadsheet), open, busy and error.
 */
export function useDriveNewFileDialog({
  enabled,
  beforeOpen,
  view,
  files,
}: {
  /** The host opens the new file (Docs/Sheets) and the user may create here. */
  enabled: boolean;
  /** From Recent, Shared with me, Starred or Trash: open Personal first. */
  beforeOpen: () => void;
  view: ViewKey;
  files: readonly DriveFile[];
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<DriveNewFileKind>("document");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openFor = useCallback(
    (next: DriveNewFileKind) => {
      if (!enabled) return;
      beforeOpen();
      setKind(next);
      setError(null);
      setOpen(true);
    },
    [beforeOpen, enabled],
  );
  const createMarkdown = useCallback(() => openFor("document"), [openFor]);
  const createSpreadsheet = useCallback(() => openFor("spreadsheet"), [openFor]);
  const close = useCallback(() => {
    if (submitting) return;
    setOpen(false);
    setError(null);
  }, [submitting]);

  return {
    open,
    setOpen,
    kind,
    submitting,
    setSubmitting,
    error,
    setError,
    close,
    createMarkdown,
    createSpreadsheet,
    defaults: resolveCreateMarkdownDialogDefaults(
      view,
      files,
      kind === "spreadsheet" ? "ycsv" : "md",
    ),
  };
}
