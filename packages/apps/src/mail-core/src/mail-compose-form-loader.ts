import { lazy } from "react";

type ComposeFormModule = typeof import("@/mail-core/src/mail-compose-form");

let loaded: ComposeFormModule | null = null;
let loading: Promise<ComposeFormModule> | null = null;

/**
 * The compose form holds the text editor, the largest part of Mail, so it is its own chunk:
 * the list shows without waiting for it. Loads it (once); a failed load (offline before it was
 * cached) is tried again on the next call.
 */
export function loadMailComposeForm(): Promise<ComposeFormModule> {
  loading ??= import("@/mail-core/src/mail-compose-form").then(
    (module) => {
      loaded = module;
      return module;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** The form once it has loaded, to render without Suspense; null before. */
export function loadedMailComposeForm(): ComposeFormModule["MailComposeForm"] | null {
  return loaded?.MailComposeForm ?? null;
}

/** The form behind Suspense, for a compose window opened before it loaded. */
export const LazyMailComposeForm = lazy(() =>
  loadMailComposeForm().then((module) => ({ default: module.MailComposeForm })),
);
