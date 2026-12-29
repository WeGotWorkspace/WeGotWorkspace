import { useState } from "react";
import { useResetOnOpen } from "@/hooks/use-reset-on-open";
import type { MailAccountDiscovery } from "@/lib/api/wgw/mail-account";
import {
  mailAccountToForm,
  type MailAccountFormValues,
} from "@/settings-core/src/settings-mail-account-form";
import {
  hostsFromDiscovery,
  isMicrosoftPersonalAddress,
  mailConnectLabels as labels,
  manualFormFromDiscovery,
  noticeFor,
  type MailConnectHosts,
  type MailConnectNotice,
  type MailConnectSignIn,
} from "@/settings-core/src/settings-mail-connect-flow";
import type { MailAccountController } from "@/settings-core/src/use-settings-mail-account";

export type MailConnectStep = 0 | 1 | 2;

/**
 * The Connect mailbox dialog's state (#401): step 1 signs in with the address alone, step 2
 * with two host names, step 3 with every setting. Steps 1 and 2 ask the server to find and
 * connect; a refused password keeps step 1, anything else not found moves on, prefilled.
 */
export function useMailConnectFlow({
  open,
  controller,
  prefill,
  onConnected,
}: {
  open: boolean;
  controller: MailAccountController;
  prefill: { name?: string; email?: string };
  onConnected: () => void;
}) {
  const [step, setStep] = useState<MailConnectStep>(0);
  const [signIn, setSignIn] = useState<MailConnectSignIn>({ name: "", email: "", password: "" });
  const [hosts, setHosts] = useState<MailConnectHosts>({ imap: "", smtp: "" });
  const [manual, setManual] = useState<MailAccountFormValues>(() => mailAccountToForm(null));
  const [notice, setNotice] = useState<MailConnectNotice>(null);
  const [refused, setRefused] = useState<MailAccountDiscovery | null>(null);
  const [working, setWorking] = useState(false);

  useResetOnOpen(open, () => {
    setStep(0);
    setSignIn({ name: prefill.name ?? "", email: prefill.email ?? "", password: "" });
    setHosts({ imap: "", smtp: "" });
    setNotice(null);
    setRefused(null);
  });

  /** Runs one discovery; resolves to its answer, or null after showing why it failed. */
  const discover = async (withHosts: boolean): Promise<MailAccountDiscovery | null> => {
    setNotice(null);
    setRefused(null);
    setWorking(true);
    const answer = await controller.discover({
      name: signIn.name.trim(),
      email: signIn.email.trim(),
      password: signIn.password,
      ...(withHosts ? { imapHost: hosts.imap.trim(), smtpHost: hosts.smtp.trim() } : {}),
    });
    setWorking(false);
    if ("failure" in answer) {
      setNotice({ kind: "error", text: answer.failure });
      return null;
    }
    if (answer.discovery.outcome === "connected") {
      onConnected();
      return null;
    }
    return answer.discovery;
  };

  /** True (with the reason shown) for an address that cannot connect with a password yet. */
  const microsoftNotYet = (email: string) => {
    if (!isMicrosoftPersonalAddress(email)) return false;
    setNotice({ kind: "error", text: labels.microsoftNotYet });
    return true;
  };

  const next = async () => {
    if (step === 0) {
      if (microsoftNotYet(signIn.email)) return;
      if (!signIn.name.trim() || !signIn.email.trim() || !signIn.password) {
        setNotice({ kind: "error", text: labels.signIn.required });
        return;
      }
      const found = await discover(false);
      if (!found) return;
      if (found.outcome !== "not_found") {
        setNotice(noticeFor(found, null));
        // Entering the settings by hand cannot help a provider that takes no password.
        if (found.outcome !== "not_supported") setRefused(found);
        return;
      }
      const guessed = hostsFromDiscovery(found, signIn.email);
      setHosts(guessed);
      setManual(manualFormFromDiscovery(signIn, guessed, found));
      setStep(1);
      return;
    }
    if (!hosts.imap.trim() || !hosts.smtp.trim()) {
      setNotice({ kind: "error", text: labels.servers.required });
      return;
    }
    const found = await discover(true);
    if (!found) return;
    setManual(manualFormFromDiscovery(signIn, hosts, found));
    setNotice(noticeFor(found, labels.manual.notFound));
    setStep(2);
  };

  /** After a refusal on step 1: the full settings, with the refused server and login filled in. */
  const enterSettings = () => {
    if (!refused) return;
    setManual(manualFormFromDiscovery(signIn, hostsFromDiscovery(refused, signIn.email), refused));
    setNotice(null);
    setRefused(null);
    setStep(2);
  };

  const finish = async () => {
    if (microsoftNotYet(manual.email)) return;
    setNotice(null);
    const failed = await controller.save(manual);
    if (failed) setNotice({ kind: "error", text: failed });
    else onConnected();
  };

  const back = () => {
    setNotice(null);
    setStep((current) => (current > 0 ? ((current - 1) as MailConnectStep) : current));
  };

  return {
    step,
    signIn,
    setSignIn,
    hosts,
    setHosts,
    manual,
    setManual,
    notice,
    /** A discovery or the final save is running. */
    busy: working || controller.busy === "save",
    /** Steps 1 and 2 are looking for servers (not the final save). */
    searching: working,
    next: () => void next(),
    finish: () => void finish(),
    back,
    /** Set while step 1 shows a refusal the user may settle in the full settings. */
    canEnterSettings: refused !== null,
    enterSettings,
  };
}

export type MailConnectFlow = ReturnType<typeof useMailConnectFlow>;
