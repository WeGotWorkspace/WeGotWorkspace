import { createElement, useCallback, useState } from "react";
import { Upload } from "lucide-react";
import { localImportEnabled, startLocalImport } from "@/lib/contacts-import/local-import";
import { useAppToast } from "@/hooks/use-app-toast";
import type { ContactCard, ContactsAPIOperations } from "@/lib/models/contacts-types";
import type { ContactsUILabels } from "@/contacts-core/src/contacts-labels";
import {
  importErrorMessageFromUnknown,
  importVcfFilesBatch,
  partitionVcfFiles,
  summarizeVcfImportOutcome,
  type VcardImportProgress,
} from "@/contacts-core/src/contacts-vcard-import";

export type UseContactsVcardImportOptions = {
  operations?: ContactsAPIOperations;
  labels: Pick<
    ContactsUILabels,
    | "importInvalidFile"
    | "importRequiresApi"
    | "toastImported"
    | "importFilesSkipped"
    | "importFailed"
  >;
  onImported?: (cards: ContactCard[]) => void;
  /** Override POST batch cap (tests). Default keeps each request small (see VCARD_IMPORT_BATCH_MAX_BYTES). */
  maxBatchBytes?: number;
  /** Spike: when the local-first flag is on, imports go through the device, not the server. */
  localImportUsername?: string | null;
};

export type ContactsVcardImportState = {
  importFiles: File[] | null;
  importDialogOpen: boolean;
  importDialogBusy: boolean;
  importDialogError: string | null;
  importDialogProgress: VcardImportProgress | null;
  beginImport: (fileList: FileList | null) => void;
  closeImportDialog: () => void;
  submitImportDialog: (files: File[], addressBookId: string) => void;
};

export function useContactsVcardImport({
  operations,
  labels: L,
  onImported,
  maxBatchBytes,
  localImportUsername,
}: UseContactsVcardImportOptions): ContactsVcardImportState {
  const { show, showError } = useAppToast();
  const [importFiles, setImportFiles] = useState<File[] | null>(null);
  const [importSkippedCount, setImportSkippedCount] = useState(0);
  const [importDialogBusy, setImportDialogBusy] = useState(false);
  const [importDialogError, setImportDialogError] = useState<string | null>(null);
  const [importDialogProgress, setImportDialogProgress] = useState<VcardImportProgress | null>(
    null,
  );

  const importDialogOpen = importFiles !== null && importFiles.length > 0;

  const beginImport = useCallback(
    (fileList: FileList | null) => {
      const { vcfFiles, skippedCount } = partitionVcfFiles(fileList);
      if (vcfFiles.length === 0) {
        showError(L.importInvalidFile);
        return;
      }
      // Local-first import needs no live API: the file is saved on this device first.
      if (!operations?.importVcards && !(localImportUsername && localImportEnabled())) {
        showError(L.importRequiresApi);
        return;
      }
      setImportDialogError(null);
      setImportDialogProgress(null);
      setImportSkippedCount(skippedCount);
      setImportFiles(vcfFiles);
    },
    [
      L.importInvalidFile,
      L.importRequiresApi,
      localImportUsername,
      operations?.importVcards,
      showError,
    ],
  );

  const closeImportDialog = useCallback(() => {
    if (importDialogBusy) return;
    setImportFiles(null);
    setImportSkippedCount(0);
    setImportDialogError(null);
    setImportDialogProgress(null);
  }, [importDialogBusy]);

  const submitImportDialog = useCallback(
    (files: File[], addressBookId: string) => {
      if (!operations?.importVcards && !(localImportUsername && localImportEnabled())) {
        showError(L.importRequiresApi);
        return;
      }
      if (!addressBookId) {
        showError(L.importFailed);
        return;
      }
      if (localImportUsername && localImportEnabled()) {
        // Spike: parse in a worker, write to this device, let the outbox sync it.
        setImportDialogBusy(true);
        const file = files.length === 1 ? files[0]! : new File(files, files[0]!.name);
        let closed = false;
        const close = () => {
          if (closed) return;
          closed = true;
          setImportFiles(null);
          setImportSkippedCount(0);
          setImportDialogProgress(null);
        };
        void startLocalImport({
          username: localImportUsername,
          file,
          addressBookId,
          onFirstChunk: close,
        })
          .catch((error) =>
            setImportDialogError(importErrorMessageFromUnknown(error, L.importFailed)),
          )
          .finally(() => setImportDialogBusy(false));
        return;
      }

      setImportDialogBusy(true);
      setImportDialogError(null);
      setImportDialogProgress(null);
      void (async () => {
        try {
          const result = await importVcfFilesBatch(
            files,
            (vcardText) => operations!.importVcards!(vcardText, { addressBookId }),
            { maxBatchBytes, onProgress: setImportDialogProgress },
          );

          // Cards a broken request created before it failed are in the book too.
          const importedCount = result.list.length + result.recoveredCount;
          const outcome = summarizeVcfImportOutcome(
            importedCount,
            result.fileErrors,
            result.blockErrorMessages,
            L.importFailed,
            {
              alreadyExisting: result.alreadyExistingCount,
              tooLarge: result.tooLargeCount,
              failedCards: result.failedCardCount,
            },
          );
          // Every card got an answer: imported, already in the book, or too large.
          // Then the import is done even when it added nothing new.
          const everyCardAnswered =
            result.fileErrors.length === 0 &&
            result.failedCardCount === 0 &&
            result.blockErrorMessages.length === 0;
          if (
            importedCount > 0 ||
            (everyCardAnswered && (result.importedFileCount > 0 || outcome.message !== null))
          ) {
            onImported?.(result.list);
            if (!outcome.failed && (importedCount > 0 || outcome.message)) {
              show(outcome.message ?? L.toastImported(importedCount), {
                icon: createElement(Upload, { className: "size-4" }),
              });
            }
            setImportFiles(null);
            setImportSkippedCount(0);
            setImportDialogProgress(null);
          }
          if (importSkippedCount > 0) {
            showError(L.importFilesSkipped(importSkippedCount));
          }
          if (outcome.failed) {
            showError(outcome.message ?? L.importFailed);
          }
          if (outcome.failed && importedCount === 0 && !everyCardAnswered) {
            setImportDialogError(outcome.message ?? L.importFailed);
          }
        } catch (error) {
          const reason = importErrorMessageFromUnknown(error, L.importFailed);
          setImportDialogError(reason);
          showError(reason);
        } finally {
          setImportDialogBusy(false);
        }
      })();
    },
    [
      L,
      importSkippedCount,
      localImportUsername,
      maxBatchBytes,
      onImported,
      operations,
      show,
      showError,
    ],
  );

  return {
    importFiles,
    importDialogOpen,
    importDialogBusy,
    importDialogError,
    importDialogProgress,
    beginImport,
    closeImportDialog,
    submitImportDialog,
  };
}
