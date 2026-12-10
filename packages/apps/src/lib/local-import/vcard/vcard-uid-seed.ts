import { sha256Hex } from "./sha256";

/**
 * The one UID rule for a vCard without UID (`.agents/specs/2388-import-queue/uid-seed.md`; the
 * server converter implements the same). Tools rewrite PRODID and REV and the line endings on every
 * export, so none of them may change the UID, or a re-import adds duplicates.
 */
/** PHP `rtrim()`: only space, tab, LF, CR, NUL and VT. JS `trim` would also strip NBSP, U+2028 and more. */
function phpRtrim(s: string): string {
  let end = s.length;
  while (end > 0 && " \t\n\r\0\x0B".includes(s[end - 1]!)) end -= 1;
  return s.slice(0, end);
}

export function vcardUidSeedText(card: string): string {
  const text = (card.charCodeAt(0) === 0xfeff ? card.slice(1) : card)
    .replace(/\r\n|\r/g, "\n")
    .replace(/\n[ \t]/g, "");
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    const line = phpRtrim(raw);
    if (line === "" || /^(PRODID|REV)[:;]/i.test(line)) continue;
    lines.push(line);
  }
  return lines.join("\n");
}

export function vcardSeededUid(card: string): string {
  const h = sha256Hex(vcardUidSeedText(card));
  return `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
