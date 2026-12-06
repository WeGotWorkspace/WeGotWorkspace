/**
 * Spike: the parse loop, shared by the worker and by the main-thread fallback
 * (used when the worker script cannot be loaded, e.g. offline from a cold start
 * without it cached). Hands results out in small chunks and waits for the
 * consumer after each, so memory stays bounded.
 */
import {
  normalizeContactUidForMatch,
  vcardToJsContact,
  VCardLimitError,
} from "./vcard-to-jscontact";
import { splitVcards } from "./vcard-text";

export type WorkerItem = {
  uid: string;
  key: string;
  card: Record<string, unknown> | null;
  error?: "payload_too_large" | "payload_too_complex" | "invalid";
  name?: string;
  isGroup: boolean;
};

export type WorkerOut =
  | { type: "total"; total: number; readMs: number; splitMs: number }
  | { type: "chunk"; items: WorkerItem[]; parsed: number }
  | { type: "done"; convertMs: number };

function nameOf(block: string): string {
  const m = /^FN:(.*)$/im.exec(block);
  return m ? m[1].trim().slice(0, 200) : "";
}

/** `emit` resolves when the consumer is ready for more. */
export async function runVcardParse(
  input: { text?: string; file?: File },
  chunkSize: number,
  emit: (m: WorkerOut) => Promise<void>,
): Promise<void> {
  const t0 = performance.now();
  const text = input.text ?? (await input.file!.text());
  const t1 = performance.now();
  const blocks = splitVcards(text);
  const t2 = performance.now();
  await emit({ type: "total", total: blocks.length, readMs: t1 - t0, splitMs: t2 - t1 });
  let items: WorkerItem[] = [];
  let parsed = 0;
  let convertMs = 0;
  for (const block of blocks) {
    const c0 = performance.now();
    let item: WorkerItem;
    try {
      const card = vcardToJsContact(block);
      const uid = String(card.uid ?? "");
      item = {
        uid,
        key: normalizeContactUidForMatch(uid),
        card,
        isGroup: card.kind === "group" || Object.keys((card.members as object) ?? {}).length > 0,
      };
    } catch (error) {
      const uidMatch = /^UID:(.*)$/im.exec(block);
      const uid = (uidMatch?.[1] ?? "").trim();
      item = {
        uid,
        key: normalizeContactUidForMatch(uid || `unparsed-${parsed}`),
        card: null,
        error: error instanceof VCardLimitError ? error.code : "invalid",
        name: nameOf(block),
        isGroup: false,
      };
    }
    convertMs += performance.now() - c0;
    items.push(item);
    parsed += 1;
    if (items.length >= chunkSize) {
      const out = items;
      items = [];
      await emit({ type: "chunk", items: out, parsed });
    }
  }
  if (items.length > 0) {
    await emit({ type: "chunk", items, parsed });
  }
  await emit({ type: "done", convertMs });
}
