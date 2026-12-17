import { useCallback } from "react";
import { useTrackAutosave } from "@/ui/autosave-status";

/** A save that finishes at once still shows Saving for this long, so the tag always appears. */
export const SETTINGS_SAVING_MIN_VISIBLE_MS = 400;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The one save path of a Settings pane whose controls write to the device (a local setting, a
 * storage mode): every change runs through it, so the header tag shows Saving then Saved for
 * every control, also when the write is done in a moment.
 */
export function useSettingsAutosave(): <T>(work: () => Promise<T> | T) => Promise<T> {
  const track = useTrackAutosave();
  return useCallback(
    <T>(work: () => Promise<T> | T): Promise<T> =>
      track(async () => {
        const [result] = await Promise.all([
          Promise.resolve().then(work),
          pause(SETTINGS_SAVING_MIN_VISIBLE_MS),
        ]);
        return result;
      }),
    [track],
  );
}
