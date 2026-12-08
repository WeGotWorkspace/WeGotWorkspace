/**
 * Request size budget for batched `.../set` calls. The server refuses a whole request above its
 * `maxSizeRequest` (JMAP session core capability), so a batch is capped by serialized size as well
 * as by object count. The limit is read from the session, never hard-coded: it differs per server.
 */
import { CORE_CAPABILITY, type JmapSession } from "@/lib/jmap-client/core/types";

/** Used when no session is known yet (offline import): half of today's server default of 2,000,000. */
export const FALLBACK_REQUEST_BYTES = 1_000_000;
/** Share of `maxSizeRequest` a batch may fill; the rest covers the envelope and encoding slack. */
const REQUEST_MARGIN = 0.8;
/** Per object: its create id, the JSON punctuation and the method envelope share. */
const OBJECT_OVERHEAD_BYTES = 256;

/** Byte budget for the objects of one request, from the session's `maxSizeRequest`. */
export function requestBudgetBytes(session: Pick<JmapSession, "capabilities"> | null): number {
  const core = session?.capabilities?.[CORE_CAPABILITY];
  const value =
    core && typeof core === "object"
      ? Number((core as Record<string, unknown>).maxSizeRequest)
      : NaN;
  const limit = Number.isFinite(value) && value > 0 ? value : FALLBACK_REQUEST_BYTES;
  return Math.floor(limit * REQUEST_MARGIN);
}

export function serializedBytes(text: string): number {
  return new TextEncoder().encode(text).length + OBJECT_OVERHEAD_BYTES;
}

/**
 * Splits `sizes` (bytes per object, in order) into runs that each stay within `budget` bytes and
 * `maxCount` objects. An object bigger than the budget goes alone in its own run, never dropped.
 * Returns the end index (exclusive) of each run.
 */
export function splitBySize(sizes: number[], budget: number, maxCount: number): number[] {
  const ends: number[] = [];
  let bytes = 0;
  let count = 0;
  sizes.forEach((size, i) => {
    if (count > 0 && (bytes + size > budget || count >= maxCount)) {
      ends.push(i);
      bytes = 0;
      count = 0;
    }
    bytes += size;
    count += 1;
  });
  if (count > 0) ends.push(sizes.length);
  return ends;
}
