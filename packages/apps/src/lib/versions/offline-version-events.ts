/**
 * In-tab notice that a file's offline history changed: a checkpoint was
 * captured, or a run reached the server. The history hook re-reads then.
 */
type Listener = (nodeId: string) => void;

const listeners = new Set<Listener>();

export function subscribeOfflineVersionChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyOfflineVersionChange(nodeId: string): void {
  for (const listener of [...listeners]) listener(nodeId);
}
