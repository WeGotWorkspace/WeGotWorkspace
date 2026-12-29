import {
  CALENDAR_SETTINGS_CAPABILITY,
  calendarExtrasCall,
  jmapErrorOf,
  retryAfterOf,
  setErrorToRequestError,
} from "@/lib/api/wgw/calendar-extras-jmap";
import { loadCalendarSetting, saveCalendarSetting } from "@/lib/api/wgw/calendar-settings-jmap";
import { parseApiErrorJson, wgwErrorMessageFromBody, wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { toApiRelativePath } from "@/lib/api/wgw/drive-jmap";
import { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapMethodError } from "@/lib/jmap-client/core/errors";
import { JmapMailClient, type JmapMailbox } from "@/lib/jmap-client/mail/JmapMailClient";
import type { JmapSetError } from "@/lib/jmap-client/core/types";
import type {
  CalendarReplyMailboxState,
  CalendarReplyMailboxUpdate,
} from "@wgw/openapi-types/calendars-types";

/**
 * The IMAP mailbox the owner's invitation replies are read from (#1589): the JMAP singleton
 * `CalendarReplyMailbox` (#3228), read when the settings pane opens. Saving and testing log in
 * to the mailbox, so a failed login is refused with its IMAP `code` (status 422, as the REST
 * route answered). Errors carry the HTTP status and the code.
 */
const TYPE = "CalendarReplyMailbox";

/** One folder to pick, from JMAP Mailbox/get: its path reads "Parent / Child". */
export type MailboxFolder = { id: string; label: string; role: string | null };

export type CalendarReplyMailboxOperations = {
  load: () => Promise<CalendarReplyMailboxState>;
  save: (update: CalendarReplyMailboxUpdate) => Promise<CalendarReplyMailboxState>;
  test: () => Promise<CalendarReplyMailboxState>;
  disconnect: () => Promise<void>;
  /** The connected mailbox's folders, INBOX first. One login, counted like a test. */
  folders: () => Promise<MailboxFolder[]>;
};

/**
 * The server allows a few mailbox logins per window (connect, save, check). A 429 says when
 * the next one may run (`Retry-After`, seconds), so the client can wait instead of failing.
 */
export class MailboxLoginsLimitedError extends WgwRequestError {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number, code?: string) {
    super(message, 429, code);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const DEFAULT_RETRY_AFTER_SECONDS = 60;

/** A refused save or test as the error the panes explain; a spent login budget says when to retry. */
function mailboxFailure(setError: JmapSetError): WgwRequestError {
  const failure = setErrorToRequestError(setError, "The mailbox could not be saved");
  if (failure.status !== 429) return failure;
  return new MailboxLoginsLimitedError(
    failure.message,
    retryAfterOf(setError) ?? DEFAULT_RETRY_AFTER_SECONDS,
    failure.code,
  );
}

/** A failed mailbox request as an error with its status and `code` (429 says when to retry). */
export async function mailboxRequestFailure(
  res: Response,
  method: string,
  path: string,
): Promise<WgwRequestError> {
  const body = await res.text();
  const detail = wgwErrorMessageFromBody(body, res.status, res.statusText);
  const code = parseApiErrorJson(body.trim())?.code;
  const message = `${method} ${path} failed (${res.status}): ${detail}`;
  const parsedCode = typeof code === "string" ? code : undefined;
  if (res.status === 429) {
    const seconds = Number(res.headers.get("Retry-After"));
    return new MailboxLoginsLimitedError(
      message,
      Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS,
      parsedCode,
    );
  }
  return new WgwRequestError(message, res.status, parsedCode);
}

export function createWgwCalendarReplyMailboxOperations(): CalendarReplyMailboxOperations {
  return {
    load: () => loadCalendarSetting<CalendarReplyMailboxState>(TYPE),
    save: (update) =>
      saveCalendarSetting<CalendarReplyMailboxState>(TYPE, { mailbox: update }, mailboxFailure),
    test: async () => {
      try {
        const response = await calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${TYPE}/test`, {});
        const { id: _id, ...state } = response.mailbox as Record<string, unknown>;
        return state as CalendarReplyMailboxState;
      } catch (error) {
        const jmapError = jmapErrorOf(error);
        throw jmapError ? mailboxFailure(jmapError) : error;
      }
    },
    disconnect: async () => {
      await saveCalendarSetting<CalendarReplyMailboxState>(TYPE, { mailbox: null });
    },
    folders: async () => {
      const mail = new JmapMailClient(createMailJmapClient());
      if (!mail.client.isConnected) await mail.client.connect();
      if (!mail.isSupported()) return [];
      try {
        const { list } = await mail.getMailboxes(["name", "parentId", "role"]);
        return mailboxFolders(list);
      } catch (error) {
        throw mailboxMethodFailure(error);
      }
    },
  };
}

function createMailJmapClient(): JmapClient {
  return new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
}

/** Mailbox/get errors as the REST errors the panes already explain. */
function mailboxMethodFailure(error: unknown): unknown {
  if (!(error instanceof JmapMethodError)) return error;
  const { args } = error;
  if (args.type === "serverUnavailable" && typeof args.retryAfter === "number") {
    return new MailboxLoginsLimitedError(error.message, args.retryAfter, "rate_limited");
  }
  return new WgwRequestError(
    error.message,
    422,
    typeof args.code === "string" ? args.code : undefined,
  );
}

/** Mailboxes as pickable folders: full path as the label, INBOX first, then by path. */
export function mailboxFolders(list: JmapMailbox[]): MailboxFolder[] {
  const byId = new Map(list.map((mailbox) => [mailbox.id, mailbox]));
  const path = (mailbox: JmapMailbox, seen = new Set<string>()): string => {
    const parent = mailbox.parentId ? byId.get(mailbox.parentId) : undefined;
    if (!parent || seen.has(parent.id)) return mailbox.name ?? mailbox.id;
    seen.add(mailbox.id);
    return `${path(parent, seen)} / ${mailbox.name ?? mailbox.id}`;
  };
  const folders = list.map((mailbox) => ({
    id: mailbox.id,
    label: path(mailbox),
    role: mailbox.role ?? null,
  }));
  return folders.sort((a, b) =>
    a.role === "inbox" ? -1 : b.role === "inbox" ? 1 : a.label.localeCompare(b.label),
  );
}
