import { useCallback, useRef, useState } from "react";
import { useForm, type DefaultValues, type FieldValues, type UseFormReturn } from "react-hook-form";
import { useAppToast } from "@/hooks/use-app-toast";
import { useFormAutosave } from "@/hooks/use-form-autosave";
import {
  getConnectivitySnapshot,
  isServerUnreachableError,
} from "@/lib/offline/core/browser-online";
import type { CrossTabTopic } from "@/lib/offline/core/cross-tab-topic";
import { notifySettingsSliceSaved, type SettingsSliceSavedEvent } from "@/lib/settings-slice-saved";
import type { ServerSettingsPhase } from "@/lib/server-settings-load";
import { useServerSettingsLoad } from "@/hooks/use-server-settings-load";
import type { LiveSourceName } from "@/lib/live/sources";

/** One server resource of a settings section: read it, and save a change to it. */
export type ServerSettingsOperations<Settings, Update> = {
  load: () => Promise<Settings>;
  save: (update: Update) => Promise<Settings>;
};

export type ServerSettingsFormController<Settings, Form extends FieldValues> = {
  phase: ServerSettingsPhase;
  /** The settings as the server last returned them. Set while ready. */
  settings: Settings | null;
  form: UseFormReturn<Form>;
  retry: () => void;
};

class ServerSettingsOfflineError extends Error {}

function isOffline(error: unknown): boolean {
  return error instanceof ServerSettingsOfflineError || isServerUnreachableError(error);
}

function sameValues(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A settings section stored on the server: read fresh when the pane opens, saved with PUT as the
 * user changes it (autosave). No local copy: offline the section says it needs a connection, and
 * a change shows an error toast. A clean section re-reads when another tab saved, when the window
 * comes back to front, and when the connection returns, so a second tab or device shows the
 * current values without a reload. An edit made while a save is in flight stays for the next one.
 */
export function useServerSettingsForm<Settings, Update, Form extends FieldValues, Message>({
  operations,
  defaultValues,
  toForm,
  updateFromForm,
  slice,
  savedTopic,
  savedMessage,
  labels,
  onSaved,
  liveSource,
}: {
  operations: ServerSettingsOperations<Settings, Update>;
  defaultValues: DefaultValues<Form>;
  toForm: (settings: Settings) => Form;
  /** The PUT body for the form values, given what the server last returned. */
  updateFromForm: (loaded: Settings, values: Form) => Update;
  slice: SettingsSliceSavedEvent;
  /** The section's cross-tab topic, and the "I saved, read again" message sent on it. */
  savedTopic: CrossTabTopic<Message>;
  savedMessage: NoInfer<Message>;
  labels: { saveError: string; saveOffline: string };
  /** After a save, with what the server had before it (for a confirmation toast). */
  onSaved?: (saved: Settings, before: Settings) => void;
  /** Re-read when this live source rings (a change made on another device). */
  liveSource?: LiveSourceName;
}): ServerSettingsFormController<Settings, Form> {
  const { showError } = useAppToast();
  const operationsRef = useRef(operations);
  operationsRef.current = operations;
  const optionsRef = useRef({ toForm, updateFromForm, onSaved });
  optionsRef.current = { toForm, updateFromForm, onSaved };
  const [settings, setSettings] = useState<Settings | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const form = useForm<Form>({ defaultValues });
  const { isDirty } = form.formState;
  const dirtyRef = useRef(isDirty);
  dirtyRef.current = isDirty;

  /** `submitted`: the values a save sent. An edit made since then stays, for the next save. */
  const apply = useCallback(
    (next: Settings, submitted?: Form) => {
      settingsRef.current = next;
      setSettings(next);
      if (!submitted || sameValues(form.getValues(), submitted)) {
        form.reset(optionsRef.current.toForm(next));
      }
    },
    [form],
  );

  const { phase, setPhase, requestRef, retry } = useServerSettingsLoad({
    read: () => operationsRef.current.load(),
    apply,
    isDirty: () => dirtyRef.current,
    isOffline,
    savedTopic,
    liveSource,
  });

  const save = form.handleSubmit(async (values) => {
    const base = settingsRef.current;
    if (!base) return;
    try {
      if (!getConnectivitySnapshot()) throw new ServerSettingsOfflineError();
      const update = optionsRef.current.updateFromForm(base, values);
      requestRef.current += 1;
      const saved = await operationsRef.current.save(update);
      apply(saved, values);
      setPhase("ready");
      optionsRef.current.onSaved?.(saved, base);
      notifySettingsSliceSaved(slice);
      savedTopic.publish(savedMessage, { otherTabsOnly: true });
    } catch (error) {
      showError(isOffline(error) ? labels.saveOffline : labels.saveError);
    }
  });

  useFormAutosave(form, save);

  return { phase, settings, form, retry };
}
