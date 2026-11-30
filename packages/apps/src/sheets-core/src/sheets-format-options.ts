import type { SheetColumn } from "@/sheets-core/src/model/view";

/**
 * Format options per column type, shared by the format bar and column settings so both
 * offer the same choices.
 */
export type IntlStyle = NonNullable<SheetColumn["dateStyle"]>;

export const STYLE_OPTIONS: { value: IntlStyle; label: string }[] = [
  { value: "short", label: "Short" },
  { value: "medium", label: "Medium" },
  { value: "long", label: "Long" },
  { value: "full", label: "Full" },
];

/** The currency's own sign (€, $, CHF) for the currency options; the code when Intl has none. */
function currencySign(code: string): string {
  try {
    const part = new Intl.NumberFormat(undefined, { style: "currency", currency: code })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return part?.value ?? code;
  } catch {
    return code;
  }
}

export const CURRENCY_OPTIONS = ["EUR", "USD", "GBP", "CHF", "SEK", "DKK", "NOK", "PLN"].map(
  (code) => {
    const sign = currencySign(code);
    return { value: code, label: sign === code ? code : `${code} (${sign})` };
  },
);
