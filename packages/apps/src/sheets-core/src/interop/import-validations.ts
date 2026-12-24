import type { ColumnDef } from "../ycsv/types";
import { colIndex } from "./a1";
import { quoteAddr } from "./source-notes";

type SourceRule = {
  type: string;
  formulae?: unknown[];
  operator?: string;
  /** Excel alert style: `stop` (default), `warning` or `information`. */
  errorStyle?: string;
};

/**
 * Excel data validation (the reader lists one rule per cell). A rule over all the data rows
 * of a column becomes the column's rule; one over a part of a column, or a second rule in the
 * column, becomes a sheet-level rule with an address (YCSV §3.3.2, §3.6). `lost` is true when
 * some rule has no YCSV form yet.
 */
export function importValidations(input: {
  validations: ReadonlyMap<string, SourceRule>;
  columns: ColumnDef[];
  refs: readonly string[];
  quoted: ReadonlySet<string>;
  /** 1 when the first row is the header: Excel row n is data row n − offset. */
  offset: number;
  rows: number;
  width: number;
}): { rangeRules: Record<string, unknown>[]; lost: boolean } {
  const { validations, columns, refs, quoted, offset, rows, width } = input;
  const perColumn = new Map<number, Map<string, { rule: SourceRule; rows: number[] }>>();
  let lost = false;
  for (const [address, rule] of validations) {
    const m = /^([A-Z]+)(\d+)$/.exec(address);
    if (!m) continue;
    const c = colIndex(m[1] as string);
    const dataRow = Number(m[2]) - offset;
    if (dataRow < 1 || dataRow > rows || c >= width) continue;
    const kinds = perColumn.get(c) ?? new Map();
    const key = JSON.stringify(rule);
    const entry = kinds.get(key) ?? { rule, rows: [] };
    entry.rows.push(dataRow);
    kinds.set(key, entry);
    perColumn.set(c, kinds);
  }
  const rangeRules: Record<string, unknown>[] = [];
  for (const [c, kinds] of perColumn) {
    const def = columns[c] as ColumnDef;
    for (const { rule, rows: ruleRows } of kinds.values()) {
      const first = String(rule.formulae?.[0] ?? "");
      let validate: Record<string, unknown> | null = null;
      if (rule.type === "list" && /^".*"$/.test(first)) {
        validate = {
          list: first
            .slice(1, -1)
            .split(",")
            .map((v) => v.trim()),
          // Warning and Information alerts let other values through; Stop is the default.
          ...(rule.errorStyle === "warning" || rule.errorStyle === "information"
            ? { list_warn: true }
            : {}),
        };
      } else if (
        (rule.type === "whole" || rule.type === "decimal") &&
        rule.operator === "between"
      ) {
        validate = {
          range: {
            min: Number(rule.formulae?.[0]),
            max: Number(rule.formulae?.[1]),
            ...(rule.type === "whole" ? { integer: true } : {}),
          },
        };
      }
      if (!validate) {
        lost = true;
        continue;
      }
      // A Warning/Information alert on a number rule has no YCSV form: kept as an error.
      if (
        !("list" in validate) &&
        (rule.errorStyle === "warning" || rule.errorStyle === "information")
      )
        lost = true;
      ruleRows.sort((x, y) => x - y);
      if (kinds.size === 1 && ruleRows.length === rows) {
        def.validate = validate;
        continue;
      }
      // Runs of consecutive rows: one address each (`status2:status5`).
      const ref = quoteAddr(refs[c] as string, quoted);
      for (let i = 0; i < ruleRows.length;) {
        let j = i;
        while (j + 1 < ruleRows.length && ruleRows[j + 1] === (ruleRows[j] as number) + 1) j += 1;
        const from = ruleRows[i] as number;
        const to = ruleRows[j] as number;
        rangeRules.push({
          at: from === to ? `${ref}${from}` : `${ref}${from}:${ref}${to}`,
          ...validate,
        });
        i = j + 1;
      }
    }
  }
  return { rangeRules, lost };
}
