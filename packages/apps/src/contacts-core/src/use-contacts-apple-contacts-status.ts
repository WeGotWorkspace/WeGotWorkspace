import { useCallback, useEffect, useRef, useState } from "react";
import {
  appleContactsOwnPasswordIds,
  appPasswordServesBook,
  type ContactsAppleContactsSource,
} from "@/contacts-core/src/contacts-apple-contacts";

/**
 * Whether an active app password already serves an address book: true or false once the list
 * is read, null while it loads or when it could not be read (no tag then, no wrong claim).
 * `refresh` reads it again, for after the setup dialog closed.
 */
export function useAppleContactsStatus(
  bookId: string,
  source: ContactsAppleContactsSource,
): { on: boolean | null; ownIds: number[]; refresh: () => void } {
  const [on, setOn] = useState<boolean | null>(null);
  const [ownIds, setOwnIds] = useState<number[]>([]);
  const request = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++request.current;
    source.listAppPasswords().then(
      (rows) => {
        if (mine !== request.current) return;
        setOn(rows.some((row) => appPasswordServesBook(row, bookId)));
        setOwnIds(appleContactsOwnPasswordIds(rows, bookId));
      },
      () => {
        if (mine === request.current) setOn(null);
      },
    );
  }, [bookId, source]);
  useEffect(() => {
    refresh();
    return () => {
      request.current++;
    };
  }, [refresh]);
  return { on, ownIds, refresh };
}
