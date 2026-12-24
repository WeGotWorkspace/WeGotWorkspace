import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  meetLowDataLabels,
  readMeetLowData,
  subscribeMeetLowData,
  writeMeetLowData,
} from "@/lib/meet-low-data";
import {
  readMeetThreadDisplay,
  subscribeMeetThreadDisplay,
  writeMeetThreadDisplay,
} from "@/lib/meet-thread-display";
import { useSettingsPrefsForm } from "@/settings-core/src/use-settings-prefs-form";

export const settingsMeetFormSchema = z.object({
  lowData: z.boolean(),
  threadDisplay: z.enum(["panel", "inline"]),
});

export type SettingsMeetFormValues = z.infer<typeof settingsMeetFormSchema>;

const resolver = zodResolver(settingsMeetFormSchema);

const readMeetForm = (): SettingsMeetFormValues => ({
  lowData: readMeetLowData(),
  threadDisplay: readMeetThreadDisplay(),
});

const writeMeetForm = (values: SettingsMeetFormValues) => {
  const lowDataStored = writeMeetLowData(values.lowData);
  const threadStored = writeMeetThreadDisplay(values.threadDisplay);
  return lowDataStored && threadStored;
};

const subscribeMeetForm = (listener: () => void) => {
  const offLowData = subscribeMeetLowData(listener);
  const offThreads = subscribeMeetThreadDisplay(listener);
  return () => {
    offLowData();
    offThreads();
  };
};

/** Meet device settings: low data mode and where threads open, on this browser. */
export function useSettingsMeetForm() {
  return useSettingsPrefsForm<SettingsMeetFormValues>({
    resolver,
    read: readMeetForm,
    write: writeMeetForm,
    subscribe: subscribeMeetForm,
    saved: { panelId: "meet", sliceId: "meet-device" },
    saveError: meetLowDataLabels.settingsSaveError,
  });
}
