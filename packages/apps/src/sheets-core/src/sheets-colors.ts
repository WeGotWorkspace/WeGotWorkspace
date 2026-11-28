/*
 * The colours the format bar offers for fill and text (YCSV §3.3.1 `fill` / `color`), in
 * the order spreadsheet users know (grey, then the rainbow). Fills are the light tints
 * common spreadsheets offer (text stays readable on them); text colours are the dark
 * shades. Stored as hex, so a spreadsheet looks the same in any YCSV reader.
 */
export const FILL_COLORS: readonly string[] = [
  "#efefef", // light grey
  "#f4cccc", // light red
  "#fce5cd", // light orange
  "#fff2cc", // light yellow
  "#d9ead3", // light green
  "#cfe2f3", // light blue
  "#d9d2e9", // light purple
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
