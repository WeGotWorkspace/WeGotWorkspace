import { useCallback, useEffect, useRef, useState } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { isApiError } from "@/lib/api/api-error";
import { createWorkspaceSource } from "@/lib/api/create-workspace-source";
import { MailboxLoginsLimitedError } from "@/lib/api/wgw/calendar-reply-mailbox";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import {
  createWgwMailAccountOperations,
  type MailAccountOperations,
  type MailAccountOwner,
  type MailAccountRecord,
} from "@/lib/api/wgw/mail-account";
import { isFetchNetworkError } from "@/lib/offline/core/browser-online";
import { incomingEmailLabels } from "@/settings-core/src/settings-incoming-email-labels";
import {
  mailAccountLabels as labels,
  mailAccountNeedsPasswordAgain,
  mailAccountPortsAreNumbers,
  mailAccountUpdateFromForm,
  type MailAccountFormValues,
} from "@/settings-core/src/settings-mail-account-form";

export type MailAccountBusy = "save" | "test" | "disconnect" | null;
export type MailAccountPhase = "loading" | "ready" | "offline" | "error";

export type MailAccountController = {
  phase: MailAccountPhase;
  account: MailAccountRecord | null;
  busy: MailAccountBusy;
  failure: string | null;
  /** Logs in to both servers, then stores. Resolves to why it failed, or null. */
  save: (values: MailAccountFormValues) => Promise<string | null>;
  check: () => void;
  disconnect: () => Promise<void>;
  retry: () => void;
};

const mockAccounts = new Map<string, MailAccountOperations>();

/** A mailbox kept in memory, for a dev build without an API and for stories. */
function createMockMailAccountOperations(owner: MailAccountOwner): MailAccountOperations {
  let account: MailAccountRecord | null = null;
  return {
    load: async () => ({ account }),
    save: async (update) => {
      account = {
        accountId: "mail-mock000001",
        kind: owner.kind,
        teamSlug: owner.kind === "team" ? owner.teamSlug : null,
        name: update.name,
        email: update.email,
        imap: { ...update.imap, port: update.imap.port ?? 993, username: update.imap.username },
        smtp: { ...update.smtp, port: update.smtp.port ?? 465, username: update.smtp.username },
        passwordSet: true,
        status: "ok",
        lastError: null,
        lastFetchedAt: null,
      } as MailAccountRecord;
      return { account };
    },
    test: async () => ({ account }),
    disconnect: async () => {
      account = null;
    },
  };
}

export function defaultMailAccountOperations(owner: MailAccountOwner): MailAccountOperations {
  return createWorkspaceSource<MailAccountOperations>({
    isLive: wgwLiveApiEnabled(),
    createLiveSource: () => createWgwMailAccountOperations(owner),
    createMockSource: () => {
      const key = owner.kind === "personal" ? "personal" : owner.teamSlug;
      let ops = mockAccounts.get(key);
      if (!ops) {
        ops = createMockMailAccountOperations(owner);
        mockAccounts.set(key, ops);
      }
      return ops;
    },
  });
}

/** One sentence for a failed request, in the words of Settings → Mail. */
export function mailAccountFailureSentence(error: unknown): string {
  if (isFetchNetworkError(error)) return incomingEmailLabels.offline;
  if (error instanceof MailboxLoginsLimitedError) {
    return incomingEmailLabels.loginsLimited(
      new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
        Date.now() + error.retryAfterSeconds * 1000,
      ),
    );
  }
  if (!isApiError(error)) return incomingEmailLabels.failed;
  if (error.status === 400 && /smtp\.password/.test(error.message)) {
    return labels.errors.smtp_password_required;
  }
  if (error.status === 400) return incomingEmailLabels.invalid;
  return (error.code && labels.errors[error.code]) || incomingEmailLabels.failed;
}

/** Settings → Mail: one mailbox (personal or a Team's), read when the pane opens. */
export function useSettingsMailAccount(
  owner: MailAccountOwner,
  operations?: MailAccountOperations,
): MailAccountController {
  const ownerKey = owner.kind === "personal" ? "personal" : owner.teamSlug;
  const [ops] = useState(() => operations ?? defaultMailAccountOperations(owner));
  const { showSuccess } = useAppToast();
  const [phase, setPhase] = useState<MailAccountPhase>("loading");
  const [account, setAccount] = useState<MailAccountRecord | null>(null);
  const accountRef = useRef<MailAccountRecord | null>(null);
  accountRef.current = account;
  const [busy, setBusy] = useState<MailAccountBusy>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    setPhase("loading");
    try {
      const state = await ops.load();
      setAccount(state.account ?? null);
      setPhase("ready");
    } catch (error) {
      setPhase(isFetchNetworkError(error) ? "offline" : "error");
    }
  }, [ops]);

  useEffect(() => {
    void load();
  }, [load, ownerKey]);

  const run = async (
    kind: Exclude<MailAccountBusy, null>,
    action: () => Promise<void>,
  ): Promise<string | null> => {
    setBusy(kind);
    setFailure(null);
    try {
      await action();
      return null;
    } catch (error) {
      const sentence = mailAccountFailureSentence(error);
      setFailure(sentence);
      return sentence;
    } finally {
      setBusy(null);
    }
  };

  const save = async (values: MailAccountFormValues): Promise<string | null> => {
    const saved = accountRef.current;
    if (!mailAccountPortsAreNumbers(values)) return labels.invalidPort;
    if (mailAccountNeedsPasswordAgain(values, saved)) return labels.passwordAgain;
    const update = mailAccountUpdateFromForm(values, saved);
    if (!update) return saved ? labels.requiredConnected : labels.required;
    const failed = await run("save", async () => {
      const next = await ops.save(update);
      setAccount(next.account ?? null);
      showSuccess(saved ? labels.saved : labels.connected);
    });
    // The dialog shows its own failure; the row keeps none.
    if (failed) setFailure(null);
    return failed;
  };

  const check = () => {
    if (!accountRef.current) return;
    void run("test", async () => {
      const next = await ops.test();
      setAccount(next.account ?? null);
      showSuccess(labels.checked);
    });
  };

  const disconnect = async () => {
    await run("disconnect", async () => {
      await ops.disconnect();
      setAccount(null);
      showSuccess(labels.disconnected);
    });
  };

  return { phase, account, busy, failure, save, check, disconnect, retry: () => void load() };
}
