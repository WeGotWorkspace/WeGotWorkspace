import { useCallback, useEffect, useRef, useState } from "react";

export type SheetsAccessEnded = {
  /** The server refused the rights for the open spreadsheet: the app shows its closed state. */
  ended: boolean;
  /**
   * Part of the live session's key: it goes up when a re-check found the rights still in
   * place after collab reported trouble, so the session opens again instead of staying stopped.
   */
  collabEpoch: number;
  /**
   * Collab reported the file gone (404) or refused (403) on load, save or room poll. One such
   * report can come from a deploy, a proxy or a server error, so it closes nothing by itself:
   * it follows a move, else asks for the rights again.
   */
  collabTrouble: (path: string) => void;
};

type Args = {
  filePath: string | null;
  /** From useDriveShareMyRights. */
  rights: { refused: boolean; answerId: number | null };
  /** Ask the server for the rights again; useDriveShareMyRights retries a read that fails. */
  refetchRights: () => Promise<unknown>;
  /** Follow the file to where it lives now; true when it moved. */
  relocate: () => Promise<boolean>;
  /** The user's own file, or a guest: no rights are read, so there is nothing to re-check. */
  noRightsRead: boolean;
};

/**
 * Whether the open spreadsheet ended, and what to do when collab reports trouble. Only a
 * definitive refusal of the rights closes it; a read that fails to reach the server leaves
 * it as it is (locked while no rights are known) and is retried. This device's copy of the
 * document is kept either way.
 */
export function useSheetsAccessEnded({
  filePath,
  rights,
  refetchRights,
  relocate,
  noRightsRead,
}: Args): SheetsAccessEnded {
  const [collabEpoch, setCollabEpoch] = useState(0);
  // The server answer shown when the trouble came in: a newer one is the re-check's result.
  const [pending, setPending] = useState<{ path: string; before: number | null } | null>(null);
  const checking = useRef(false);
  const ended = Boolean(filePath) && rights.refused;

  // Read at the time of the report, so the callback stays one function and collab's URLs
  // (which carry it) do not change with every rights update.
  const latest = useRef({
    filePath,
    noRightsRead,
    refetchRights,
    relocate,
    answerId: rights.answerId,
  });
  useEffect(() => {
    latest.current = { filePath, noRightsRead, refetchRights, relocate, answerId: rights.answerId };
  });

  const collabTrouble = useCallback((path: string) => {
    const now = latest.current;
    if (path !== now.filePath || checking.current) return;
    checking.current = true;
    void (async () => {
      try {
        const moved = await now.relocate().catch(() => false);
        if (moved || now.noRightsRead) return;
        setPending({ path, before: latest.current.answerId });
        await now.refetchRights().catch(() => undefined);
      } finally {
        checking.current = false;
      }
    })();
  }, []);

  useEffect(() => {
    if (!pending) return;
    if (pending.path !== filePath || rights.refused) {
      setPending(null);
      return;
    }
    // A newer answer with rights: the trouble was passing. Open the live session again.
    if (rights.answerId !== null && rights.answerId !== pending.before) {
      setPending(null);
      setCollabEpoch((epoch) => epoch + 1);
    }
  }, [filePath, pending, rights.answerId, rights.refused]);

  return { ended, collabEpoch, collabTrouble };
}
