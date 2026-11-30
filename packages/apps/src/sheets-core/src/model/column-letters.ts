// Column letters (§4.2), kept apart so the file layer can use them without the ops.
/** Spreadsheet column letters for a 1-based position: 1 → A, 26 → Z, 27 → AA. */
export function columnLetters(position: number): string {
  let n = position;
  let out = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
