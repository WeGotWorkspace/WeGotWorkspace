/*
 * The palette the format bar offers for both fill and text (YCSV §3.3.1 `fill` / `color`),
 * as other spreadsheets do: one grid, the same for both. Row one is the dark shades, row
 * two the light tints; grey first, then red → purple. Stored as hex, so a spreadsheet
 * looks the same in any YCSV reader.
 */
const DARK = ["#666666", "#cc0000", "#e69138", "#bf9000", "#38761d", "#1155cc", "#674ea7"];
const LIGHT = ["#d9d9d9", "#ea9999", "#f9cb9c", "#ffe599", "#b6d7a8", "#9fc5e8", "#b4a7d6"];

/** Columns of the grid: "no colour" + seven shades on row one, seven tints + custom on two. */
export const SHEETS_COLOR_COLUMNS = 8;
export const SHEETS_COLORS: readonly string[] = [...DARK, ...LIGHT];
