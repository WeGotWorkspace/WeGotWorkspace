import { LOCAL, sheetsOf, partsOf } from "./workbook";
import type { SheetRef } from "./ops";
import { cleanRule, readRangeRules, VALIDATE_KEY, type RangeRule } from "./range-rules";
import type { ColumnValidation } from "./view";

function meta(sheet: SheetRef) {
  const map = sheetsOf(sheet.doc).get(sheet.id);
  if (!map) throw new Error(`no sheet ${sheet.id}`);
  return partsOf(map).meta;
}

/** Set the rule at an address (id form). An empty rule removes it. One undo step. */
export function setRangeRule(sheet: SheetRef, at: string, rule: ColumnValidation): void {
  sheet.doc.transact(() => {
    const m = meta(sheet);
    const rules = readRangeRules(m);
    const clean = cleanRule(rule);
    const at_ = rules.findIndex((r) => r.at === at);
    const next: RangeRule[] = [...rules];
    if (!clean) {
      if (at_ >= 0) next.splice(at_, 1);
    } else if (at_ >= 0) next[at_] = { at, ...clean };
    // A new rule goes last: where rules overlap the later one wins (spec §3.7 order).
    else next.push({ at, ...clean });
    if (next.length) m.set(VALIDATE_KEY, next);
    else m.delete(VALIDATE_KEY);
  }, LOCAL);
}

export function removeRangeRule(sheet: SheetRef, at: string): void {
  setRangeRule(sheet, at, {});
}
