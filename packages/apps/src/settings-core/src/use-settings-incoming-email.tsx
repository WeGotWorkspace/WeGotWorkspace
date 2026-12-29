import { useCallback, useEffect, useRef, useState } from "react";
import { useOnReconnect } from "@/hooks/use-connectivity";
import { useLivePull } from "@/lib/live/use-live-pull";
import { useAppToast } from "@/hooks/use-app-toast";
import { isApiError } from "@/lib/api/api-error";
import { isFetchNetworkError } from "@/lib/offline/core/browser-online";
import { MailboxLoginsLimitedError } from "@/lib/api/wgw/calendar-reply-mailbox";
import { incomingEmailLabels as labels } from "@/settings-core/src/settings-incoming-email-labels";
import {
  defaultIncomingMailboxOperations,
  incomingEmailNeedsPasswordAgain,
  incomingEmailUpdateFromForm,
  type IncomingEmailFormValues,
  type IncomingMailbox,
  type IncomingMailboxOperations,
} from "@/settings-core/src/settings-incoming-email-source";
import { loadServerSettings, type ServerSettingsPhase } from "@/lib/server-settings-load";

export type IncomingEmailBusy = "connect" | "save" | "test" | "disconnect" | null;

export type SettingsIncomingEmailController = {
  phase: ServerSettingsPhase;
  /** The connected mailbox as the server last returned it; null when none is connected. */
  mailbox: IncomingMailbox | null;
  busy: IncomingEmailBusy;
  /** Why the last check or disconnect failed (a save reports its reason to its dialog). */
  failure: string | null;
  /**
   * Connects the mailbox (first time) or saves edits to it. Both log in first and store
   * nothing when that fails. Resolves to why it failed, or null.
   */
  save: (values: IncomingEmailFormValues) => Promise<string | null>;
  /** Check connection: logs in again to test the saved mailbox. */
  check: () => void;
  disconnect: () => Promise<void>;
  retry: () => void;
};

/** One sentence for a failed mailbox request; `errors` overrides the copy per error code. */
export function mailboxFailureSentence(
  error: unknown,
  errors: Record<string, string> = labels.errors,
): string {
  if (isFetchNetworkError(error)) return labels.offline;
  if (error instanceof MailboxLoginsLimitedError) {
    return labels.loginsLimited(formatTime(Date.now() + error.retryAfterSeconds * 1000));
  }
  if (!isApiError(error)) return labels.failed;
  if (error.status === 429) return labels.loginsLimited(formatTime(Date.now() + 60_000));
  if (error.status === 400) return labels.invalid;
  return (error.code && (errors[error.code] ?? labels.errors[error.code])) || labels.failed;
}

/** The server's mailbox, read fresh when a pane opens and again when the connection returns. */
export function useIncomingMailboxLoad(
  operations: IncomingMailboxOperations,
  apply: (mailbox: IncomingMailbox | null) => void,
  isDirty: () => boolean,
) {
  const operationsRef = useRef(operations);
  operationsRef.current = operations;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const [phase, setPhase] = useState<ServerSettingsPhase>("loading");
  const requestRef = useRef(0);

  const load = useCallback(
    (quiet: boolean) =>
      loadServerSettings({
        quiet,
        requestRef,
        read: () => operationsRef.current.load(),
        isDirty: () => isDirtyRef.current(),
        isOffline: isFetchNetworkError,
        setPhase,
        apply: (next) => {
          applyRef.current(next.mailbox);
          setPhase("ready");
        },
      }),
    [],
  );

  useEffect(() => {
    void load(false);
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  useOnReconnect(
    useCallback(() => {
      void load(phaseRef.current === "ready");
    }, [load]),
  );
  // The mailbox is a calendar setting (#3228): a change on another device rings it.
  useLivePull("CalendarSettings", () => {
    if (phaseRef.current === "ready" && !isDirtyRef.current()) void load(true);
  });

  return { phase, setPhase, requestRef, operationsRef, retry: () => void load(false) };
}

/**
 * Settings → Incoming email (#1589). The mailbox is connected and edited in one dialog: Save
 * logs in with what was typed and stores it only when that works. Nothing logs in by itself;
 * Check connection logs in again to test the saved mailbox.
 */
export function useSettingsIncomingEmail(
  operations: IncomingMailboxOperations = defaultIncomingMailboxOperations(),
): SettingsIncomingEmailController {
  const { showSuccess } = useAppToast();
  const [mailbox, setMailbox] = useState<IncomingMailbox | null>(null);
  const mailboxRef = useRef<IncomingMailbox | null>(null);
  mailboxRef.current = mailbox;
  const [busy, setBusy] = useState<IncomingEmailBusy>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const apply = useCallback((next: IncomingMailbox | null) => setMailbox(next), []);
  const { phase, setPhase, requestRef, operationsRef, retry } = useIncomingMailboxLoad(
    operations,
    apply,
    () => false,
  );
  const applyReady = (next: IncomingMailbox | null) => {
    apply(next);
    setPhase("ready");
  };

  /** Runs one request; the failure sentence is set, and also returned for a dialog. */
  const run = async (
    kind: Exclude<IncomingEmailBusy, null>,
    action: () => Promise<void>,
  ): Promise<string | null> => {
    setBusy(kind);
    setFailure(null);
    requestRef.current += 1;
    try {
      await action();
      return null;
    } catch (error) {
      const sentence = mailboxFailureSentence(error);
      setFailure(sentence);
      return sentence;
    } finally {
      setBusy(null);
    }
  };

  const save = async (values: IncomingEmailFormValues): Promise<string | null> => {
    const saved = mailboxRef.current;
    if (!portIsNumber(values)) return labels.invalid;
    if (incomingEmailNeedsPasswordAgain(values, saved)) return labels.passwordAgain;
    const update = incomingEmailUpdateFromForm(values, saved);
    if (!update) return saved ? labels.requiredConnected : labels.required;
    const failed = await run(saved ? "save" : "connect", async () => {
      const next = await operationsRef.current.save(update);
      applyReady(next.mailbox);
      showSuccess(saved ? labels.saved : labels.connected);
    });
    // The dialog shows its own failure; the row keeps none.
    if (failed) setFailure(null);
    return failed;
  };

  // Each check is one login, and the server allows only a few in a row: nothing checks by
  // itself, only this action.
  const check = () => {
    if (!mailboxRef.current) return;
    void run("test", async () => {
      const next = await operationsRef.current.test();
      applyReady(next.mailbox);
      showSuccess(labels.checked);
    });
  };

  const disconnect = async () => {
    await run("disconnect", async () => {
      await operationsRef.current.disconnect();
      applyReady(null);
      showSuccess(labels.disconnected);
    });
  };

  return { phase, mailbox, busy, failure, save, check, disconnect, retry };
}

/** An empty port means the usual one; anything else must be digits, not sent as typed. */
function portIsNumber(values: IncomingEmailFormValues): boolean {
  return /^\d*$/.test(values.port.trim());
}

/** "14:32", in the user's own clock. */
function formatTime(ms: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(ms);
}
