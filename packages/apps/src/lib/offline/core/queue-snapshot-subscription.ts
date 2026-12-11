/**
 * Live snapshot of a queue for the UI: once now, then after every change in
 * this tab or another (`onChanged`) and when connectivity flips. Reads never
 * overlap; a change during a read triggers one more read. Returns the
 * unsubscribe function.
 */
export function subscribeQueueSnapshot<T>(options: {
  label: string;
  read: () => Promise<T>;
  onChanged: (listener: () => void) => () => void;
  listener: (snapshot: T) => void;
}): () => void {
  let closed = false;
  let reading = false;
  let again = false;

  const refresh = async () => {
    if (closed) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        const snapshot = await options.read();
        if (!closed) options.listener(snapshot);
      } while (again && !closed);
    } catch (error) {
      console.warn(`[${options.label}] queue read failed`, error);
    } finally {
      reading = false;
    }
  };

  const stopChanges = options.onChanged(() => void refresh());
  const onConnectivity = () => void refresh();
  if (typeof window !== "undefined") {
    window.addEventListener("online", onConnectivity);
    window.addEventListener("offline", onConnectivity);
  }
  void refresh();

  return () => {
    closed = true;
    stopChanges();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onConnectivity);
      window.removeEventListener("offline", onConnectivity);
    }
  };
}
