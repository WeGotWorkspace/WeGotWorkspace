import type { RuleKind } from "@/sheets-core/src/model/cond-format";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** The words of a preset (the rules list and the menu say the same thing). */
export function presetSayings(labels: SheetsLabels) {
  return {
    negative: labels.ruleNegative,
    valid: labels.ruleValid,
    invalid: labels.ruleInvalid,
    empty: labels.ruleEmpty,
    duplicates: labels.ruleDuplicates,
    checked: labels.ruleChecked,
    unchecked: labels.ruleUnchecked,
    greater: labels.ruleGreater,
    less: labels.ruleLess,
    equal: labels.ruleEqual,
    contains: labels.ruleContains,
  };
}

/** The name of a condition, for its select and the menu. */
export function kindLabel(kind: RuleKind, labels: SheetsLabels): string {
  switch (kind) {
    case "negative":
      return labels.ruleNegative;
    case "valid":
      return labels.ruleValid;
    case "invalid":
      return labels.ruleInvalid;
    case "empty":
      return labels.ruleEmpty;
    case "duplicates":
      return labels.ruleDuplicates;
    case "checked":
      return labels.ruleChecked;
    case "unchecked":
      return labels.ruleUnchecked;
    case "greater":
      return labels.ruleGreaterMenu.replace("…", "");
    case "less":
      return labels.ruleLessMenu.replace("…", "");
    case "equal":
      return labels.ruleEqualMenu.replace("…", "");
    case "contains":
      return labels.ruleContains("…").replace(/ “…”$/, "");
  }
}
