/**
 * Random id from an alphabet (the spike used nanoid's customAlphabet; the app has no nanoid 5).
 * Unbiased: each byte is masked to the next power of two and bytes past the alphabet are
 * skipped, so every character is equally likely (a plain modulo favours the first ones).
 */
function customAlphabet(alphabet: string, size: number): () => string {
  const mask = (2 << (31 - Math.clz32((alphabet.length - 1) | 1))) - 1;
  return () => {
    let out = "";
    while (out.length < size) {
      for (const byte of crypto.getRandomValues(new Uint8Array(size * 2))) {
        const index = byte & mask;
        if (index < alphabet.length) out += alphabet[index];
        if (out.length === size) break;
      }
    }
    return out;
  };
}

const rowGen = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 10);
const shortGen = customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  3,
);
const sheetGen = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 8);

export const newRowId = (): string => `r_${rowGen()}`;
export const newSheetId = (): string => `s_${sheetGen()}`;

/**
 * Short column ids (spike 4: ≤ 4 chars saves ~25% of the sidecar, the id is stored once per
 * cell). Unique within the sheet; a concurrent insert of the same random id by two peers is
 * a 1 in 238k chance per pair of inserts and is not handled.
 */
export function newColId(taken: { has(id: string): boolean }): string {
  for (;;) {
    const id = `c${shortGen()}`;
    if (!taken.has(id)) return id;
  }
}
