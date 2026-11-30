import { useCallback, useMemo, useRef, useState, type ChangeEvent } from "react";
import { FileUp } from "lucide-react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConnectivity } from "@/hooks/use-connectivity";
import { normalizeApiVirtualPath } from "@/lib/files/api-path";
import type { FileHomeImport } from "@/docs-core/src/docs-home-workspace";
import { sheetsImportLabels as labels } from "./sheets-import-labels";
import { IMPORT_ACCEPT, importInWorker, InteropFailure } from "./client";
import type { ImportReport } from "./import";

/**
 * Hands the import report to the spreadsheet the import opens. In memory on purpose (as
 * Docs' Word import): the report shows once, not after a refresh.
 */
const pending = new Map<string, ImportReport>();

/** The report for this spreadsheet, left in place so a repeated effect (StrictMode) sees it too. */
export function peekPendingImportReport(apiPath: string): ImportReport | null {
  return pending.get(normalizeApiVirtualPath(apiPath)) ?? null;
}

/** Drops the report once it was shown, so it appears only once. */
export function clearPendingImportReport(apiPath: string): void {
  pending.delete(normalizeApiVirtualPath(apiPath));
}

/**
 * Import a spreadsheet file on the Sheets home (#2443): a "New ▾" item opens the picker,
 * the home's name-and-folder dialog picks the `.ycsv` path, a worker converts, and the new
 * spreadsheet opens with its import report.
 */
export function useSheetsImport({
  enabled,
  create,
}: {
  enabled: boolean;
  /** Save the YCSV text at `apiPath` and open it. */
  create: (apiPath: string, text: string) => void;
}): FileHomeImport | undefined {
  const { online } = useConnectivity();
  const { show, showError, dismiss } = useAppToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [running, setRunning] = useState(false);

  const onImportFiles = useCallback(
    (entries: { file: File; apiPath: string }[]) => {
      const [first] = entries;
      if (!first) return;
      setRunning(true);
      const toastId = show(labels.importing(first.file.name));
      void importInWorker(first.file)
        .then(({ text, report }) => {
          pending.set(normalizeApiVirtualPath(first.apiPath), report);
          create(first.apiPath, text);
        })
        .catch((error: unknown) => {
          const code = error instanceof InteropFailure ? error.code : "unreadable";
          showError(labels.failed(first.file.name), { description: labels.reason(code) });
        })
        .finally(() => {
          dismiss(toastId);
          setRunning(false);
        });
    },
    [create, dismiss, show, showError],
  );

  const menuItems = useMemo(
    () => [
      {
        id: "import-spreadsheet",
        label: labels.menuItem,
        icon: <FileUp aria-hidden />,
        disabled: !online || running,
        description: online ? undefined : labels.offline,
        onClick: () => inputRef.current?.click(),
      },
    ],
    [online, running],
  );

  if (!enabled) return undefined;
  return {
    menuItems,
    onImportFiles,
    dialogLabels: {
      title: labels.dialogTitle,
      description: labels.dialogDescription,
      confirm: labels.dialogConfirm,
    },
    picker: (onPick) => (
      <input
        ref={inputRef}
        type="file"
        accept={IMPORT_ACCEPT}
        hidden
        aria-hidden
        tabIndex={-1}
        data-testid="sheets-import-file-input"
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const files = Array.from(event.target.files ?? []).slice(0, 1);
          event.target.value = "";
          if (files.length > 0) onPick(files);
        }}
      />
    ),
  };
}
