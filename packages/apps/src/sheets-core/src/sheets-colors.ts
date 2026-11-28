/*
 * The colours the format bar offers for fill and text (YCSV §3.3.1 `fill` / `color`).
 * Soft fills keep text readable; text colours are dark enough on white. Stored as hex in
 * the file, so a spreadsheet looks the same in any YCSV reader.
 */
export type SheetsColorName = "grey" | "yellow" | "green" | "blue" | "red" | "purple" | "orange";

export const FILL_COLORS: readonly { name: SheetsColorName; hex: string }[] = [
  { name: "grey", hex: "#f1f3f4" },
  { name: "yellow", hex: "#fff3cd" },
  { name: "green", hex: "#e6f4ea" },
  { name: "blue", hex: "#e8f0fe" },
  { name: "red", hex: "#fce4e4" },
  { name: "purple", hex: "#f3e8fd" },
];

export const TEXT_COLORS: readonly { name: SheetsColorName; hex: string }[] = [
  { name: "grey", hex: "#5f6368" },
  { name: "red", hex: "#c5221f" },
  { name: "orange", hex: "#b06000" },
  { name: "green", hex: "#137333" },
  { name: "blue", hex: "#1967d2" },
  { name: "purple", hex: "#8430ce" },
];
