import { useDeviceProfileQuestion } from "@/lib/offline/core/device-profile-question";
import { offlineDeviceLabels as labels } from "@/settings-core/src/settings-offline-device-labels";
import { useAppToast } from "@/hooks/use-app-toast";
import { Button } from "@/button/src/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";

/** Set to "1" in localStorage to see the question in an automated browser (e2e of this dialog). */
export const ASK_PROFILE_IN_AUTOMATION_KEY = "wgw.test.askDeviceProfile";

/**
 * Automated browsers (`navigator.webdriver`) skip the question: the live e2e specs sign in
 * through cookies and none of them is about the device. A spec that tests the question sets
 * `ASK_PROFILE_IN_AUTOMATION_KEY` first.
 */
function skipsQuestion(): boolean {
  if (typeof navigator === "undefined" || navigator.webdriver !== true) return false;
  try {
    return window.localStorage.getItem(ASK_PROFILE_IN_AUTOMATION_KEY) !== "1";
  } catch {
    return true;
  }
}

/**
 * The first-sign-in question: is this device yours, or shared? A device that never answered is
 * asked once. Existing devices keep today's behavior until they answer, so nothing here blocks
 * the app; the dialog only waits for the person.
 */
export function DeviceProfileQuestionDialog() {
  const { shouldAsk, pendingConfirm, answer, cancelConfirm } = useDeviceProfileQuestion();
  const { showError } = useAppToast();
  const respond = (
    profile: "own" | "shared",
    options: { confirmed?: boolean } | undefined,
    fallback: string | null,
  ) => {
    void answer(profile, options).catch((error) =>
      showError(fallback ?? (error instanceof Error ? error.message : String(error))),
    );
  };
  return (
    <AlertDialog open={shouldAsk && !skipsQuestion()}>
      <AlertDialogContent>
        {pendingConfirm ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{labels.sharedTitle}</AlertDialogTitle>
              <AlertDialogDescription>
                {labels.sharedDescription(pendingConfirm.unsent, pendingConfirm.queuedUploads)}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="outline" onClick={cancelConfirm}>
                {labels.cancel}
              </Button>
              <Button
                variant="destructive"
                onClick={() => respond("shared", { confirmed: true }, null)}
              >
                {labels.sharedConfirm}
              </Button>
            </AlertDialogFooter>
          </>
        ) : (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Whose device is this?</AlertDialogTitle>
              <AlertDialogDescription>
                On your own device your apps keep their data here, so they work offline. On a shared
                device nothing is kept after you sign out, and notifications stay off. You can
                change this later in Settings.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button
                variant="outline"
                onClick={() => respond("shared", undefined, labels.countFailed)}
              >
                {labels.profileShared}
              </Button>
              <Button variant="primary" onClick={() => respond("own", undefined, null)}>
                {labels.profileOwn}
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
