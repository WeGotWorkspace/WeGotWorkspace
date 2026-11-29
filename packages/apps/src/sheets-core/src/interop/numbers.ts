/** A number in the file's canonical form: no float noise (spike 11), never exponent form. */
export function canonicalNumber(n: number): string {
  if (!Number.isFinite(n)) return "";
  const clean = Number(n.toPrecision(15));
  const text = String(clean);
  if (!/e/i.test(text)) return text;
  return clean.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
}
