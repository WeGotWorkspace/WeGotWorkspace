/**
 * Runs offline-version work of one collab room in order within this tab: a
 * capture, a base write after a save and an upload never interleave on the
 * same run. A failed task does not stop the ones after it.
 */
const tails = new Map<string, Promise<unknown>>();

export function serialPerRoom<T>(room: string, task: () => Promise<T>): Promise<T> {
  const previous = tails.get(room) ?? Promise.resolve();
  const next = previous.then(task, task);
  const tail = next.catch(() => undefined);
  tails.set(room, tail);
  void tail.then(() => {
    if (tails.get(room) === tail) tails.delete(room);
  });
  return next;
}
