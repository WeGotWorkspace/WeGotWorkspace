import { useDeferredValue, useMemo } from "react";
import type * as Y from "yjs";
import { docToText } from "@/sheets-core/src/model/file";
import { TextEditorSource } from "@/text-editor-core/src/text-editor-source";
import "@/text-editor-core/src/text-editor.css";

export type SheetsSourcePaneProps = {
  doc: Y.Doc;
  /** The workbook's change counter: the text follows every edit, a beat behind typing. */
  version: number;
  label: string;
};

/**
 * The spreadsheet as its YCSV file, read only, in the Docs source viewer (line numbers,
 * wrapped lines). Editing the file's text while others edit the cells would fight the
 * collab doc, so the grid stays the place to change things.
 */
export function SheetsSourcePane({ doc, version, label }: SheetsSourcePaneProps) {
  const deferred = useDeferredValue(version);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the doc mutates in place; version says when
  const text = useMemo(() => docToText(doc), [doc, deferred]);
  return (
    <div className="sheets-workspace__source">
      <TextEditorSource
        value={text}
        onChange={() => undefined}
        editable={false}
        formatLabel={label}
      />
    </div>
  );
}
