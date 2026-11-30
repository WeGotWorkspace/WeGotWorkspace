import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import { Button } from "@/button/src/button";
import { docToText } from "@/sheets-core/src/model/file";
import { applySourceText, type SourceProblem } from "@/sheets-core/src/model/source-apply";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SourceView } from "@/source-view/src/source-view";
import "./sheets-source-pane.css";

export type SheetsSourcePaneProps = {
  doc: Y.Doc;
  /** The workbook's change counter: the text follows every edit, a beat behind typing. */
  version: number;
  awareness?: Awareness;
  /** View or comment rights: the text shows, it cannot be changed. */
  readOnly?: boolean;
  labels: SheetsLabels;
};

/** True while someone else has this spreadsheet open (any awareness state but mine). */
function useOthersPresent(awareness: Awareness | undefined): boolean {
  const read = useCallback(() => {
    if (!awareness) return false;
    for (const clientId of awareness.getStates().keys())
      if (clientId !== awareness.clientID) return true;
    return false;
  }, [awareness]);
  const [present, setPresent] = useState(read);
  useEffect(() => {
    if (!awareness) return;
    const update = () => setPresent(read());
    update();
    awareness.on("change", update);
    return () => awareness.off("change", update);
  }, [awareness, read]);
  return present;
}

/**
 * The spreadsheet as its YCSV file, in the shared source viewer (line numbers, wrapped
 * lines). Editable like Docs' source: typing changes a local draft, leaving the field
 * applies it as one undo step (ids of sheets, columns and rows stay, so styles and widths
 * keep their place). Text that does not parse stays a draft with the problem shown; the
 * grid does not change. While someone else is in the spreadsheet the source is read only,
 * because a whole-file write would fight their cell edits (Docs locks its source too).
 */
export function SheetsSourcePane({
  doc,
  version,
  awareness,
  readOnly = false,
  labels,
}: SheetsSourcePaneProps) {
  const deferred = useDeferredValue(version);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the doc mutates in place; version says when
  const text = useMemo(() => docToText(doc), [doc, deferred]);
  const [draft, setDraftState] = useState<string | null>(null);
  // Blur can come before React re-renders after the last keystroke: read the draft here.
  const draftRef = useRef<string | null>(null);
  const setDraft = useCallback((next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const [problem, setProblem] = useState<SourceProblem | null>(null);
  const othersPresent = useOthersPresent(awareness);
  const editable = !othersPresent && !readOnly;

  // Someone joined mid-edit: drop the draft rather than write over their work later.
  useEffect(() => {
    if (!othersPresent) return;
    setDraft(null);
    setProblem(null);
  }, [othersPresent, setDraft]);

  const apply = useCallback(() => {
    const draft = draftRef.current;
    if (draft === null || !editable) return;
    if (draft === text) {
      setDraft(null);
      setProblem(null);
      return;
    }
    const result = applySourceText(doc, draft);
    if (result.ok) {
      setDraft(null);
      setProblem(null);
    } else setProblem(result.problem);
  }, [doc, editable, setDraft, text]);

  const discard = useCallback(() => {
    setDraft(null);
    setProblem(null);
  }, [setDraft]);

  return (
    <div className="sheets-workspace__source sheets-source-pane">
      <SourceView
        className="sheets-source-pane__view"
        value={draft ?? text}
        onChange={(next) => {
          setDraft(next);
          if (problem) setProblem(null);
        }}
        onBlur={apply}
        editable={editable}
        formatLabel={labels.sourceFormat}
      />
      {problem ? (
        <div className="sheets-source-pane__status is-problem" role="alert">
          <span className="sheets-source-pane__message">
            {labels.sourceProblem(problem.message, problem.line)}
          </span>
          <Button variant="outline" size="sm" onClick={discard}>
            {labels.sourceDiscard}
          </Button>
        </div>
      ) : othersPresent ? (
        <div className="sheets-source-pane__status" role="status">
          <span className="sheets-source-pane__message">{labels.sourceLocked}</span>
        </div>
      ) : null}
    </div>
  );
}
