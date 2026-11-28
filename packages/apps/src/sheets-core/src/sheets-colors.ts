/*
 * The colours the format bar offers for fill and text (YCSV §3.3.1 `fill` / `color`), in
 * the order spreadsheet users know (grey, then the rainbow). Fills are the "light 1" tints
 * common spreadsheets offer (clearly visible, dark text stays readable on them); text colours are the dark
 * shades. Stored as hex, so a spreadsheet looks the same in any YCSV reader.
 */
export const FILL_COLORS: readonly string[] = [
  "#d9d9d9", // light grey
  "#ea9999", // light red
  "#f9cb9c", // light orange
  "#ffe599", // light yellow
  "#b6d7a8", // light green
  "#9fc5e8", // light blue
  "#b4a7d6", // light purple
];

export const TEXT_COLORS: readonly string[] = [
  "#666666", // dark grey
  "#cc0000", // red
  "#e69138", // orange
  "#bf9000", // dark yellow
  "#38761d", // green
  "#1155cc", // blue
  "#674ea7", // purple
];
