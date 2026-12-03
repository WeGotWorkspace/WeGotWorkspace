import { useRef, type KeyboardEvent } from "react";
import { NoteTitleCaretsLayer } from "@/note-detail-view/src/note-title-carets";
import {
  useKeepSelectionOnRemoteEdit,
  useNoteTitleCarets,
} from "@/note-detail-view/src/use-note-title-carets";
import { useNoteTitleField } from "@/note-detail-view/src/use-note-title-field";
import { LinkifiedTextarea } from "@/ui/linkified-textarea";
import type { TextareaAutosizeProps } from "@/ui/textarea-autosize";

/** A `Y.Text` key and the awareness field its carets travel in (`CollabTextField` in text-editor-core). */
export type CollabTextareaField = { key: string; selectionField: string };

export type CollabTextareaProps = Omit<
  TextareaAutosizeProps,
  "value" | "onChange" | "readOnly" | "ref"
> & {
  /** The text outside a live room (the form's own value). */
  value: string;
  /** The `Y.Text` and the awareness field its carets travel in. */
  field: CollabTextareaField;
  readOnly?: boolean;
  /** Outside a live room: the form's own change path. */
  onChange: (value: string) => void;
  /** One line: Enter does nothing (a subject). */
  singleLine?: boolean;
  /** Classes of the wrapper that holds the carets layer. */
  wrapperClassName?: string;
};

/**
 * A plain-text field that is the form's controlled textarea without a live room and a bound
 * `Y.Text` with the other people's carets inside one (a `NoteCollabYDocProvider`). One place
 * for the pattern Tasks uses for its notes; Mail uses it for the subject and the body.
 */
export function CollabTextarea({
  value,
  field: collabField,
  readOnly = false,
  onChange,
  singleLine = false,
  wrapperClassName,
  onKeyDown,
  ...textarea
}: CollabTextareaProps) {
  const field = useNoteTitleField({
    title: value,
    readOnly,
    onTitleEdit: onChange,
    ytextKey: collabField.key,
  });
  const ref = useRef<HTMLTextAreaElement>(null);
  const editable = field.onChange != null;
  const carets = useNoteTitleCarets(ref, { publish: editable, field: collabField });
  useKeepSelectionOnRemoteEdit(ref, collabField, field.value);
  return (
    <div className={wrapperClassName}>
      <LinkifiedTextarea
        {...textarea}
        ref={ref}
        value={field.value}
        readOnly={!editable}
        onChange={editable ? (event) => field.onChange?.(event.target.value) : undefined}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (singleLine && event.key === "Enter") event.preventDefault();
          onKeyDown?.(event);
        }}
      />
      <NoteTitleCaretsLayer textareaRef={ref} carets={carets} value={field.value} />
    </div>
  );
}
