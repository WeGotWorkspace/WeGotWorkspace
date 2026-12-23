import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/button/src/button";
import { CollectionState } from "@/collection-state/src/collection-state";
import { useOnReconnect } from "@/hooks/use-connectivity";
import { useAppToast } from "@/hooks/use-app-toast";
import {
  createMailJmapSource,
  type MailJmapSource,
  type MailLiveData,
} from "@/lib/api/wgw/mail-jmap-source";
import type { MailOutboxNotice } from "@/lib/offline/mail/mail-outbox";
import { WorkspaceLiveAppShell } from "@/lib/live/workspace-live-app-shell";
import { useLivePull } from "@/lib/live/use-live-pull";
import { MailWorkspace } from "@/mail-core/src/mail-workspace";

const EMPTY: MailLiveData = {
  accounts: [],
  mailboxes: [],
  threads: [],
  contacts: [],
  session: { user: { displayName: "" } },
};

/** The open view and conversation live in the address, so a refresh comes back to them. */
function readLocation(): { view?: string; thread?: string } {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  return {
    view: params.get("view") ?? undefined,
    thread: params.get("thread") ?? undefined,
  };
}

function mailNoticeText(notice: MailOutboxNotice): string {
  if (notice.kind === "notApplied") {
    return `${notice.count === 1 ? "A change" : `${notice.count} changes`} could not be applied (${notice.reason}). The mailbox shows what the server has.`;
  }
  const subject = notice.subject ? `"${notice.subject}"` : "The message";
  return notice.savedAsDraft
    ? `${subject} could not be sent (${notice.reason}). It is saved as a draft.`
    : `${subject} could not be sent (${notice.reason}).`;
}

function writeLocation(patch: { view?: string; thread?: string }) {
  const params = new URLSearchParams(window.location.search);
  for (const [key, value] of Object.entries(patch)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  const query = params.toString();
  const next = `${window.location.pathname}${query ? `?${query}` : ""}`;
  if (next !== `${window.location.pathname}${window.location.search}`) {
    window.history.replaceState(window.history.state, "", next);
  }
}

/**
 * Mail with the live JMAP source (#401). Loads every mailbox the user may use, rings in new
 * mail from the doorbell, and shows where to connect a mailbox when there is none.
 */
export function MailApp({ source: given }: { source?: MailJmapSource } = {}) {
  const source = useMemo(() => given ?? createMailJmapSource(), [given]);
  const navigate = useNavigate();
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<unknown>(null);
  const [data, setData] = useState<MailLiveData>(EMPTY);
  const [successVersion, setSuccessVersion] = useState(0);
  const [initial] = useState(readLocation);
  const loadingRef = useRef<Promise<void> | null>(null);

  const load = useCallback(
    (quiet: boolean) => {
      // One load at a time; a ring during a load is answered by that load.
      if (loadingRef.current) return loadingRef.current;
      const run = (async () => {
        try {
          const next = await source.load();
          setData(next);
          setPhase("ready");
          setSuccessVersion((version) => version + 1);
        } catch (failure) {
          if (!quiet) {
            setError(failure);
            setPhase("error");
          }
          throw failure;
        } finally {
          loadingRef.current = null;
        }
      })();
      loadingRef.current = run;
      return run;
    },
    [source],
  );

  useEffect(() => {
    void load(false).catch(() => {});
  }, [load]);

  // More of a first fill arrives after the load (#401 chunk H).
  useEffect(() => source.subscribe((next) => setData(next)), [source]);

  // A queued change the server refused after the screen that made it was gone.
  const { showError } = useAppToast();
  useEffect(
    () =>
      source.subscribeNotices?.((notices) => {
        for (const notice of notices) showError(mailNoticeText(notice));
      }),
    [source, showError],
  );

  // Stable: the list closes the open conversation when these change (a new view).
  const onViewChange = useCallback((view: string) => writeLocation({ view, thread: "" }), []);
  const onThreadChange = useCallback((thread: string) => writeLocation({ thread }), []);
  const onLogout = useCallback(() => window.location.assign("/logout"), []);

  useLivePull(
    "Mail",
    useCallback(async () => {
      try {
        await load(true);
        return true;
      } catch {
        return false;
      }
    }, [load]),
    { enabled: phase === "ready" },
  );
  useOnReconnect(
    useCallback(() => {
      void load(true).catch(() => {});
    }, [load]),
  );

  return (
    <WorkspaceLiveAppShell
      phase={phase}
      error={error}
      retry={() => {
        setPhase("loading");
        void load(false).catch(() => {});
      }}
      errorTitle="Could not load mail"
      successVersion={successVersion}
      render={() =>
        phase === "ready" && data.accounts.length === 0 ? (
          <CollectionState
            icon={<Mail className="size-12" />}
            action={
              <Button
                type="button"
                label="Connect a mailbox"
                onClick={() =>
                  void navigate({ to: "/settings/$section", params: { section: "mail" } })
                }
              />
            }
          >
            No mailbox is connected yet. Connect yours in Settings, or ask a Team admin to connect
            the Team&apos;s mailbox.
          </CollectionState>
        ) : (
          <MailWorkspace
            data={data}
            session={data.session}
            operations={source.operations}
            listLoading={phase === "loading"}
            initialView={initial.view}
            initialThreadId={initial.thread}
            onViewChange={onViewChange}
            onThreadChange={onThreadChange}
            onLogout={onLogout}
          />
        )
      }
    />
  );
}
