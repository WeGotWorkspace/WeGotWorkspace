import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  MailAPIOperations,
  MailSearchCursor,
  MailServerSearch,
} from "@/lib/models/mail-types";
import type { MailSearchQuery } from "@/mail-core/src/mail-search";

/** The server search starts when typing stops this long. */
export const MAIL_SERVER_SEARCH_DELAY_MS = 400;

/** Pages one search asks for on its own, and re-queries of an incomplete one (the server indexes more each time). */
const MAX_AUTO_PAGES = 20;
const MAX_RETRIES = 2;

export type MailServerSearchState = {
  /** Conversations the server found; they show next to what this device finds. */
  hits: ReadonlySet<string>;
  /** The server search is running (the first page or more). */
  pending: boolean;
  hasMore: boolean;
  /** A mailbox's server could not search all of it. */
  incomplete: boolean;
  /** No connection: only mail on this device was searched. */
  offline: boolean;
  /** The next page of results. */
  more: () => void;
};

const NONE: ReadonlySet<string> = new Set();

/** What of a parsed search the server checks; null when it holds nothing for the server (tags). */
export function serverSearchOf(query: MailSearchQuery): MailServerSearch | null {
  const { from, to, subject, isUnread, isStarred, hasAttachment } = query;
  // The server has no body-only condition: Body words go as text (subject, people and body), so
  // its hits may also match a Body word elsewhere in the mail.
  const terms = [...query.terms, ...query.body];
  const any =
    terms.length + from.length + to.length + subject.length > 0 ||
    isUnread ||
    isStarred ||
    hasAttachment;
  return any ? { terms, from, to, subject, isUnread, isStarred, hasAttachment } : null;
}

type Found = {
  key: string;
  hits: ReadonlySet<string>;
  cursor: MailSearchCursor | null;
  incomplete: boolean;
  offline: boolean;
  pages: number;
  retries: number;
};

/**
 * The server half of a Mail search (#401), so a search skips no mail: when typing stops, one
 * request per mailbox; "more" asks for the next page. The search on this device runs at once
 * and does not wait for it.
 */
export function useMailServerSearch(
  operations: MailAPIOperations | undefined,
  query: MailSearchQuery,
): MailServerSearchState {
  const key = JSON.stringify(serverSearchOf(query));
  // Stable while the search is the same, however often the parsed query is made again.
  const server = useMemo(() => JSON.parse(key) as MailServerSearch | null, [key]);
  const search = operations?.searchMail;
  const [found, setFound] = useState<Found | null>(null);
  const [pending, setPending] = useState(false);
  const current = useRef(key);
  current.current = key;

  useEffect(() => {
    setFound(null);
    if (!server || !search) {
      setPending(false);
      return;
    }
    setPending(true);
    const timer = setTimeout(() => {
      search(server, null)
        .then((page) => {
          if (current.current !== key) return;
          setFound({ key, hits: new Set(page.threadIds), ...page, pages: 1, retries: 0 });
        })
        .catch(() => {
          if (current.current === key) {
            setFound({
              key,
              hits: NONE,
              cursor: null,
              incomplete: true,
              offline: false,
              pages: MAX_AUTO_PAGES,
              retries: MAX_RETRIES,
            });
          }
        })
        .finally(() => {
          if (current.current === key) setPending(false);
        });
    }, MAIL_SERVER_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key, search, server]);

  const more = useCallback(() => {
    if (!server || !search || !found?.cursor || pending) return;
    setPending(true);
    search(server, found.cursor)
      .then((page) => {
        if (current.current !== key) return;
        setFound((prev) =>
          prev && prev.key === key
            ? {
                ...prev,
                hits: new Set([...prev.hits, ...page.threadIds]),
                cursor: page.cursor,
                incomplete: prev.incomplete || page.incomplete,
                pages: prev.pages + 1,
              }
            : prev,
        );
      })
      .catch(() => {
        if (current.current === key) {
          setFound((prev) => (prev ? { ...prev, cursor: null, incomplete: true } : prev));
        }
      })
      .finally(() => {
        if (current.current === key) setPending(false);
      });
  }, [found, key, pending, search, server]);

  // The first page is not all: keep asking until the cursor ends (bounded).
  useEffect(() => {
    if (found?.key === key && found.cursor && found.pages < MAX_AUTO_PAGES) more();
  }, [found, key, more]);

  // A search the server could not finish (mail not indexed yet) asks again, a bounded number of times.
  const retry = useCallback(() => {
    if (!server || !search || !found || found.offline) return;
    setPending(true);
    search(server, null)
      .then((page) => {
        if (current.current !== key) return;
        setFound((prev) =>
          prev && prev.key === key
            ? {
                ...prev,
                hits: new Set([...prev.hits, ...page.threadIds]),
                cursor: page.cursor,
                incomplete: page.incomplete,
                pages: 1,
                retries: prev.retries + 1,
              }
            : prev,
        );
      })
      .catch(() => {
        if (current.current === key) {
          setFound((prev) => (prev ? { ...prev, cursor: null, retries: MAX_RETRIES } : prev));
        }
      })
      .finally(() => {
        if (current.current === key) setPending(false);
      });
  }, [found, key, search, server]);
  useEffect(() => {
    if (
      found?.key === key &&
      !found.cursor &&
      found.incomplete &&
      !found.offline &&
      !pending &&
      found.retries < MAX_RETRIES
    ) {
      retry();
    }
  }, [found, key, pending, retry]);

  const live = found && found.key === key ? found : null;
  return {
    hits: live?.hits ?? NONE,
    pending,
    hasMore: Boolean(live?.cursor),
    incomplete: live?.incomplete ?? false,
    offline: live?.offline ?? false,
    more,
  };
}
