import { useEffect, useRef } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import {
  isSaveFailureDocStatus,
  isToastDocStatus,
  isTransientDocStatus,
} from "@/text-editor-core/docs-collab/docs-collab-status";

/** Shows a toast once per document status that is meant as a toast (saved, save failed). */
export function useDocsStatusToasts(docStatus: string | null | undefined) {
  const { showSuccess, showError } = useAppToast();
  const toasted = useRef<string>("");
  useEffect(() => {
    if (!docStatus || !isToastDocStatus(docStatus)) {
      toasted.current = "";
      return;
    }
    if (toasted.current === docStatus) return;
    toasted.current = docStatus;
    if (isTransientDocStatus(docStatus)) {
      showSuccess(docStatus);
      return;
    }
    if (isSaveFailureDocStatus(docStatus)) {
      showError(docStatus);
    }
  }, [docStatus, showError, showSuccess]);
}
