import type * as Y from "yjs";
import { columnNamesShown } from "./model/header-row";
import { ruleItems } from "./model/range-rules";
import { removeRangeRule } from "./model/range-rules-ops";
import type { SheetView } from "./model/view";
import type { SheetSettings } from "./sheets-sheet-dialog";

/** What the sheet settings dialog shows of a sheet: its names, header, tab colour and range rules. */
export function sheetSettingsOf(doc: Y.Doc, id: string, view: SheetView) {
  const sheet: SheetSettings = {
    id,
    name: view.name,
    ref: view.ref,
    header: columnNamesShown({ doc, id }),
    tabColor: view.tabColor,
  };
  return {
    sheet,
    rules: ruleItems(view),
    onRemoveRule: (sheetId: string, at: string) => removeRangeRule({ doc, id: sheetId }, at),
  };
}
