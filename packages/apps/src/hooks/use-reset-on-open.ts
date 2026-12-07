import { useEffect, useRef } from "react";

/**
 * Runs `reset` once each time a dialog opens, so props that change while it is open (our own
 * save coming back) do not clobber what is being typed.
 */
export function useResetOnOpen(open: boolean, reset: () => void): void {
  const wasOpenRef = useRef(false);
  const resetRef = useRef(reset);
  resetRef.current = reset;
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    resetRef.current();
  }, [open]);
}
