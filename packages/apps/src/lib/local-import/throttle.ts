/**
 * A re-read notice at most once per `minGapMs`: every re-read parses a whole
 * list, so one notice per chunk of 200 would make a long import quadratic.
 */
export function createThrottledNotifier(notify: (username: string) => void, minGapMs = 15_000) {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (username: string): void => {
    const wait = last + minGapMs - Date.now();
    if (wait <= 0) {
      last = Date.now();
      notify(username);
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      last = Date.now();
      notify(username);
    }, wait);
  };
}

/** True while this tab sends import batches: live inbound pulls wait (they would double the request rate). */
let sending = false;
export const setImportSending = (value: boolean): void => {
  sending = value;
};
export const isImportSending = (): boolean => sending;
