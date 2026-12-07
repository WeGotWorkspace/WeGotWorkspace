import { sha256Hex } from "./sha256";

/**
 * The one UID rule for a vCard without UID (`.agents/specs/2388-import-queue/uid-seed.md`; the
 * server converter implements the same). Tools rewrite PRODID and REV and the line endings on every
 * export, so none of them may change the UID, or a re-import adds duplicates.
 */
export function vcardUidSeedText(card: string): string {
  const text = (card.charCodeAt(0) === 0xfeff ? card.slice(1) : card)
    .replace(/\r\n|\r/g, "\n")
    .replace(/\n[ \t]/g, "");
  return text
    .split("\n")
    .filter((line) => line.trim() !== "" && !/^(PRODID|REV)[:;]/i.test(line))
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n");
}

export function vcardSeededUid(card: string): string {
  const h = sha256Hex(vcardUidSeedText(card));
  return `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
