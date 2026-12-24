/**
 * Tells every live pull of this origin that a domain's cache was wiped. A JMAP adapter keeps
 * its `/changes` cursor in memory; after a wipe that cursor still matches the server, so
 * without this a healthy push would never list the wiped rows again.
 */
const CHANNEL_NAME = "wgw-offline-domain-wiped";

type Listener = (domain: string) => void;

const listeners = new Set<Listener>();
let channel: BroadcastChannel | null | undefined;

function openChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : (() => {
          const next = new BroadcastChannel(CHANNEL_NAME);
          next.onmessage = (event: MessageEvent) => {
            if (typeof event.data === "string") notify(event.data);
          };
          return next;
        })();
  return channel;
}

function notify(domain: string): void {
  for (const listener of [...listeners]) listener(domain);
}

/** Runs in this tab and, through the channel, in every other tab. */
export function announceDomainWiped(domain: string): void {
  notify(domain);
  openChannel()?.postMessage(domain);
}

/** Returns the function that stops listening. */
export function onDomainWiped(domain: string, listener: () => void): () => void {
  openChannel();
  const wrapped: Listener = (wiped) => {
    if (wiped === domain) listener();
  };
  listeners.add(wrapped);
  return () => {
    listeners.delete(wrapped);
  };
}
