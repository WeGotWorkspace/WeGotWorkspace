import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../engine/engine";
import { conditionalLook, makeStyleContext } from "../grid/style-formula";
import { docToText, textToDoc } from "./file";
import { renameColumn } from "./ops";
import { Workbook } from "./view";
import {
  addRule,
  readRules,
  styleWithMovedRule,
  styleWithReplacedRule,
  styleWithRule,
  styleWithoutRule,
  describePreset,
  parseChain,
  presetFromTyped,
  presetToTyped,
  presetCondition,
  recognisePreset,
  removeRule,
  setBase,
  type RulePreset,
} from "./cond-format";

const PRESETS: RulePreset[] = [
  { kind: "negative" },
  { kind: "empty" },
  { kind: "duplicates" },
  { kind: "checked" },
  { kind: "unchecked" },
  { kind: "valid" },
  { kind: "invalid" },
  { kind: "greater", value: 100 },
  { kind: "less", value: -2.5 },
  { kind: "equal", value: 7 },
  { kind: "equal", value: 'say "hi"' },
  { kind: "contains", value: "it's" },
];

describe("preset conditions", () => {
  it.each(["score", "Unit price", "q1"])("a preset reads back from its own text (%s)", (ref) => {
    for (const preset of PRESETS)
      expect(recognisePreset(presetCondition(preset, ref), ref)).toEqual(preset);
  });

  it("does not take a hand-written condition for a preset", () => {
    expect(recognisePreset("@score < min_score", "score")).toBeUndefined();
    expect(recognisePreset("@other < 0", "score")).toBeUndefined();
  });
});

describe("rule chains", () => {
  it("adds a rule in front and keeps the existing formula as written", () => {
    const existing = 'IF(OR(@score < 0,   @score > 100), "#fce4e4")';
    const next = addRule(existing, { condition: "@score = 5", value: "#B6D7A8" });
    expect(next).toBe(`IF(@score = 5, "#b6d7a8", ${existing})`);
  });

  it("makes a plain colour the colour of the other cells", () => {
    expect(addRule("#ffffff", { condition: "@x < 0", value: "#ea9999" })).toBe(
      'IF(@x < 0, "#ea9999", "#ffffff")',
    );
    expect(addRule(undefined, { condition: "@x < 0", value: "#ea9999" })).toBe(
      'IF(@x < 0, "#ea9999")',
    );
  });

  it("reads the spec's examples", () => {
    const chain = parseChain('IF(@voorraad < min_voorraad, "#fff3cd", "#ffffff")', "voorraad");
    expect(chain.rules.map((r) => [r.condition, r.value])).toEqual([
      ["@voorraad < min_voorraad", "#fff3cd"],
    ]);
    expect(chain.base).toBe("#ffffff");
    const nested = parseChain('IF(AND(@a < 1, @a > 0), "#111", IF(@a = ",", "#222"))', "a");
    expect(nested.rules.map((r) => r.condition)).toEqual(["AND(@a < 1, @a > 0)", '@a = ","']);
  });

  it("keeps a formula that is no chain as the tail", () => {
    const chain = parseChain('IF(@a < 0, "#111", @colour)', "a");
    expect(chain.rules).toHaveLength(1);
    expect(chain.tail).toBe("@colour");
    expect(parseChain("IF(@a, 1, 2)", "a")).toEqual({ rules: [], tail: "IF(@a, 1, 2)" });
  });

  it("removes one rule and leaves the rest as it was", () => {
    const formula = 'IF(@a < 0, "#111", IF(@a > 9, "#222", IF(@a = 5, "#333")))';
    expect(removeRule(formula, "a", 0)).toBe('IF(@a > 9, "#222", IF(@a = 5, "#333"))');
    expect(removeRule(formula, "a", 1)).toBe('IF(@a < 0, "#111", IF(@a = 5, "#333"))');
    expect(removeRule(formula, "a", 2)).toBe('IF(@a < 0, "#111", IF(@a > 9, "#222"))');
  });

  it("falls back to the plain colour when the last rule goes", () => {
    expect(removeRule('IF(@a < 0, "#111", "#fff")', "a", 0)).toBe("#fff");
    expect(removeRule('IF(@a < 0, "#111")', "a", 0)).toBeUndefined();
  });

  it("sets the colour of the other cells under the rules", () => {
    const formula = 'IF(@a < 0, "#111", IF(@a > 9, "#222"))';
    expect(setBase(formula, "a", "#EEE")).toBe('IF(@a < 0, "#111", IF(@a > 9, "#222", "#eee"))');
    expect(setBase(formula, "a", undefined)).toBe(formula);
    expect(setBase(undefined, "a", "#eee")).toBe("#eee");
  });
});

/** A one-sheet file, its styled cells evaluated the way the grid does. */
function look(file: string, column: string) {
  const doc = new Y.Doc();
  textToDoc(file, doc);
  const book = new Workbook(doc);
  const engine = new WorkbookEngine(doc);
  const id = book.sheetIds()[0] as string;
  const view = book.view(id) as NonNullable<ReturnType<Workbook["view"]>>;
  const columns = view.columns;
  const col = columns.find((c) => c.ref === column) as (typeof columns)[number];
  const values = {
    get: (key: string) => {
      const at = key.lastIndexOf("@");
      return engine.value(id, key.slice(0, at), key.slice(at + 1));
    },
    raw: () => "",
  };
  const rows = view.rowIds.map((rowId) => ({ rowId }));
  const ctx = makeStyleContext(values, columns, rows, book.defs(id));
  return {
    doc,
    id,
    fills: rows.map(
      (row) => conditionalLook(col, col.style, { ...ctx, currentRow: row.rowId })?.fill,
    ),
    colors: rows.map(
      (row) => conditionalLook(col, col.style, { ...ctx, currentRow: row.rowId })?.color,
    ),
  };
}

const sheet = (style: string, rows: string[], type = "") =>
  `---\ntitle: t\ncolumns:\n  - ref: score${type}\n    style:\n${style}\n  - ref: name\n---\n${rows.join("\n")}\n`;

describe("rendering conditional style formulas", () => {
  it("renders every preset on real rows", () => {
    const rows = ["score,name", "-3,a", "5,b", "5,c", ",d", "120,e"];
    const fill = (preset: RulePreset) =>
      look(
        sheet(
          `      fill: 'IF(${presetCondition(preset, "score").replaceAll("'", "''")}, "#ff0000")'`,
          rows,
        ),
        "score",
      ).fills;
    expect(fill({ kind: "negative" })).toEqual([
      "#ff0000",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(fill({ kind: "greater", value: 4 })).toEqual([
      undefined,
      "#ff0000",
      "#ff0000",
      undefined,
      "#ff0000",
    ]);
    expect(fill({ kind: "less", value: 0 })).toEqual([
      "#ff0000",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(fill({ kind: "equal", value: 5 })).toEqual([
      undefined,
      "#ff0000",
      "#ff0000",
      undefined,
      undefined,
    ]);
    expect(fill({ kind: "empty" })).toEqual([
      undefined,
      undefined,
      undefined,
      "#ff0000",
      undefined,
    ]);
    expect(fill({ kind: "duplicates" })).toEqual([
      undefined,
      "#ff0000",
      "#ff0000",
      undefined,
      undefined,
    ]);
  });

  it("renders contains and equals text on a text column", () => {
    const rows = ["score,name", "Apple pie,a", "pineapple,b", "plum,c"];
    const fill = (preset: RulePreset) =>
      look(sheet(`      fill: 'IF(${presetCondition(preset, "score")}, "#00ff00")'`, rows), "score")
        .fills;
    expect(fill({ kind: "contains", value: "APPLE" })).toEqual(["#00ff00", "#00ff00", undefined]);
    expect(fill({ kind: "equal", value: "PLUM" })).toEqual([undefined, undefined, "#00ff00"]);
  });

  it("renders checked and unchecked", () => {
    const rows = ["score,name", "true,a", "false,b", ",c"];
    const fill = (preset: RulePreset) =>
      look(
        sheet(
          `      fill: 'IF(${presetCondition(preset, "score")}, "#00ff00")'`,
          rows,
          "\n    type: boolean",
        ),
        "score",
      ).fills;
    expect(fill({ kind: "checked" })).toEqual(["#00ff00", undefined, undefined]);
    expect(fill({ kind: "unchecked" })).toEqual([undefined, "#00ff00", "#00ff00"]);
  });

  it("renders a file's own formulas: other columns, defs, text colour, bold", () => {
    const file = `---
title: t
defs:
  limit: 4
columns:
  - ref: score
    style:
      fill: IF(@score < limit, "#fff3cd", "#ffffff")
      color: IF(AND(@score < limit, @score > 0), "#856404")
      bold: IF(@score > 100)
  - ref: name
---
score,name
3,a
5,b
-1,c
`;
    const r = look(file, "score");
    expect(r.fills).toEqual(["#fff3cd", "#ffffff", "#fff3cd"]);
    expect(r.colors).toEqual(["#856404", undefined, undefined]);
  });

  it("a formula that cannot be read draws nothing", () => {
    const r = look(sheet('      fill: IF(@score <, "#f00")', ["score,name", "1,a"]), "score");
    expect(r.fills).toEqual([undefined]);
  });
});

describe("looks: text colour, fill, text style", () => {
  const rule = {
    preset: { kind: "negative" } as RulePreset,
    look: { fill: "#ea9999", color: "#990000", bold: true as const, strikethrough: true as const },
  };

  it("writes one chain per field and reads them back as one rule", () => {
    const style = styleWithRule(undefined, "score", rule);
    expect(style).toEqual({
      fill: 'IF(@score < 0, "#ea9999")',
      color: 'IF(@score < 0, "#990000")',
      bold: "IF(@score < 0, TRUE())",
      strikethrough: "IF(@score < 0, TRUE())",
    });
    const { rules, tails } = readRules(style, "score");
    expect(tails).toEqual([]);
    expect(rules).toHaveLength(1);
    expect(rules[0]?.preset).toEqual({ kind: "negative" });
    expect(rules[0]?.look).toEqual(rule.look);
  });

  it("removes a rule from every field", () => {
    const style = styleWithRule(undefined, "score", rule);
    expect(styleWithoutRule(style, "score", "@score < 0")).toBeUndefined();
  });

  it("renders text style marks", () => {
    const file = sheet("      bold: IF(@score < 0, TRUE())\n      italic: IF(@score > 0, TRUE())", [
      "score,name",
      "-1,a",
      "2,b",
    ]);
    const doc = new Y.Doc();
    textToDoc(file, doc);
    const book = new Workbook(doc);
    const engine = new WorkbookEngine(doc);
    const id = book.sheetIds()[0] as string;
    const view = book.view(id) as NonNullable<ReturnType<Workbook["view"]>>;
    const col = view.columns[0] as (typeof view.columns)[number];
    const values = {
      get: (k: string) =>
        engine.value(id, k.slice(0, k.lastIndexOf("@")), k.slice(k.lastIndexOf("@") + 1)),
      raw: () => "",
    };
    const rows = view.rowIds.map((rowId) => ({ rowId }));
    const ctx = makeStyleContext(values, view.columns, rows, book.defs(id));
    const at = (i: number) =>
      conditionalLook(col, col.style, { ...ctx, currentRow: (rows[i] as { rowId: string }).rowId });
    expect(at(0)?.bold).toBe(true);
    expect(at(0)?.italic).toBeFalsy();
    expect(at(1)?.italic).toBe(true);
  });
});

describe("moving a rule", () => {
  const style = {
    fill: 'IF(@a > 4, "#ffe599", IF(@a < 1, "#fff3cd", "#ffffff"))',
    bold: "IF(@a > 4, TRUE())",
  };
  it("swaps the order in every field and keeps the base colour", () => {
    const down = styleWithMovedRule(style, "a", "@a > 4", 1);
    expect(down?.fill).toBe('IF(@a < 1, "#fff3cd", IF(@a > 4, "#ffe599", "#ffffff"))');
    expect(down?.bold).toBe("IF(@a > 4, TRUE())");
    expect(styleWithMovedRule(down, "a", "@a > 4", -1)).toEqual(style);
  });
  it("leaves the first rule where it is when moved up", () => {
    expect(styleWithMovedRule(style, "a", "@a > 4", -1)).toEqual(style);
  });
});

describe("replacing a rule", () => {
  it("keeps the place in the order and drops the old look", () => {
    const style = {
      fill: 'IF(@a > 4, "#ffe599", IF(@a < 1, "#fff3cd", "#ffffff"))',
      color: 'IF(@a < 1, "#cc0000")',
    };
    const next = styleWithReplacedRule(style, "a", "@a < 1", {
      preset: { kind: "equal", value: 7 },
      look: { color: "#1155cc" },
    });
    expect(next?.color).toBe('IF(@a = 7, "#1155cc")');
    expect(next?.fill).toBe('IF(@a > 4, "#ffe599", "#ffffff")');
  });
});

describe("valid / invalid conditions", () => {
  const validated = (preset: RulePreset, rows: string[]) =>
    look(
      `---\ntitle: t\ncolumns:\n  - ref: score\n    type: number\n    validate:\n      range:\n        min: 0\n    style:\n      fill: 'IF(${presetCondition(preset, "score")}, "#ff0000")'\n  - ref: name\n---\n${rows.join("\n")}\n`,
      "score",
    ).fills;

  it("marks values that break the column's validation, empty counts as valid", () => {
    const rows = ["score,name", "-3,a", "5,b", ",c"];
    expect(validated({ kind: "invalid" }, rows)).toEqual(["#ff0000", undefined, undefined]);
    expect(validated({ kind: "valid" }, rows)).toEqual([undefined, "#ff0000", "#ff0000"]);
  });
});

describe("round trip and rename", () => {
  const file = sheet("      fill: 'IF(@score < 0, \"#ea9999\")'", ["score,name", "-1,a", "2,b"]);

  it("a rule survives a source round trip as the same text", () => {
    const doc = new Y.Doc();
    textToDoc(file, doc);
    const text = docToText(doc);
    expect(text).toContain('fill: IF(@score < 0, "#ea9999")');
    const again = new Y.Doc();
    textToDoc(text, again);
    expect(docToText(again)).toBe(text);
  });

  it("renaming the column rewrites its rules", () => {
    const doc = new Y.Doc();
    textToDoc(file, doc);
    const book = new Workbook(doc);
    const id = book.sheetIds()[0] as string;
    const view = book.view(id) as NonNullable<ReturnType<Workbook["view"]>>;
    renameColumn({ doc, id }, view.colIds[0] as string, "punten");
    expect(docToText(doc)).toContain('fill: IF(@punten < 0, "#ea9999")');
  });

  it("renaming rewrites rules that set every flag", () => {
    const flags = ["bold", "italic", "underline", "strikethrough"]
      .map((f) => `      ${f}: IF(@score < 0, TRUE())`)
      .join("\n");
    const doc = new Y.Doc();
    textToDoc(sheet(flags, ["score,name", "-1,a"]), doc);
    const book = new Workbook(doc);
    const id = book.sheetIds()[0] as string;
    const view = book.view(id) as NonNullable<ReturnType<Workbook["view"]>>;
    renameColumn({ doc, id }, view.colIds[0] as string, "punten");
    const out = docToText(doc);
    expect(out).not.toContain("@score");
    for (const f of ["bold", "italic", "underline", "strikethrough"])
      expect(out).toContain(`${f}: IF(@punten < 0, TRUE())`);
  });
});

describe("setBase", () => {
  it("sets a mark under the rules", () => {
    expect(setBase("IF(@a < 0, TRUE())", "a", "TRUE()")).toBe("IF(@a < 0, TRUE(), TRUE())");
  });

  it("keeps a chain that ends in a file formula", () => {
    const formula = 'IF(@a < 0, "#111", @colour)';
    expect(setBase(formula, "a", "#fff")).toBe(formula);
    expect(setBase(formula, "a", undefined)).toBe(formula);
  });
});

describe("percent columns", () => {
  it("'greater than 50' matches the stored 0.6 and not 0.4, and the list says 50", () => {
    const preset = presetFromTyped({ kind: "greater", value: 50 }, "percent");
    const rule = styleWithRule(undefined, "pct", { preset, look: { fill: "#ff0000" } });
    const file = `---\ntitle: t\ncolumns:\n  - ref: pct\n    type: percent\n    style:\n      fill: '${String(rule?.fill)}'\n---\npct\n0.6\n0.4\n`;
    expect(look(file, "pct").fills).toEqual(["#ff0000", undefined]);
    const say = { greater: (n: number) => `Greater than ${n}` } as never;
    expect(describePreset(presetToTyped(preset, "percent"), say)).toBe("Greater than 50");
  });

  it("INVALID follows the rule and the type the cell corner uses", () => {
    const file = sheet(
      "      bold: INVALID(@score)",
      ["score,name", "5,a", "-1,b", "x,c"],
      "\n    type: number",
    );
    const doc = new Y.Doc();
    textToDoc(file, doc);
    const book = new Workbook(doc);
    const engine = new WorkbookEngine(doc);
    const id = book.sheetIds()[0] as string;
    const view = book.view(id) as NonNullable<ReturnType<Workbook["view"]>>;
    const col = view.columns[0] as (typeof view.columns)[number];
    const values = {
      get: (k: string) =>
        engine.value(id, k.slice(0, k.lastIndexOf("@")), k.slice(k.lastIndexOf("@") + 1)),
      raw: () => "",
    };
    const rows = view.rowIds.map((rowId) => ({ rowId }));
    // Row 2 breaks only a range rule; row 3 only the column type (no rule at all).
    const ctx = makeStyleContext(values, view.columns, rows, book.defs(id), (r) => ({
      rule: r === 1 ? { range: { min: 0 } } : undefined,
      type: "number",
    }));
    const at = (i: number) =>
      conditionalLook(col, col.style, { ...ctx, currentRow: (rows[i] as { rowId: string }).rowId });
    expect(at(0)?.bold).toBeFalsy();
    expect(at(1)?.bold).toBe(true);
    expect(at(2)?.bold).toBe(true);
  });
});
