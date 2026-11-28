export type ColumnDef = {
  ref?: string;
  name?: string;
  type?: ColumnType;
  [k: string]: unknown;
};

export type ColumnType =
  "string" | "number" | "currency" | "percent" | "date" | "time" | "datetime" | "boolean";

export type YcsvFile = {
  frontmatter: Record<string, unknown>;
  columns: ColumnDef[];
  header: string[];
  rows: string[][];
  /** The first CSV row is a header (§4.1); false: every row is data and `header` is empty. */
  hasHeader?: boolean;
};
