import { notifyContactsCacheChanged } from "@/lib/offline/contacts/contacts-cache-changed";
import { createThrottledNotifier } from "@/lib/local-import/throttle";

/** Tells the open Contacts lists (every tab) to re-read the cache, throttled. */
export const notifyImportProgress = createThrottledNotifier(notifyContactsCacheChanged);
