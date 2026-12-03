import { CollabTextarea } from "@/note-detail-view/src/collab-text-field";
import { TEXT_FIELDS_BODY } from "@/lib/collab/docs-collab-text-fields-shape";
import type { CollabTextField } from "@/text-editor-core/docs-collab/docs-collab-title-selection";
import { TASK_DESCRIPTION_MAX_LENGTH } from "@/tasks-core/src/task-text-session";

/** The description's `Y.Text` and the awareness field its carets travel in. */
export const TASK_DESCRIPTION_FIELD: CollabTextField = {
  key: TEXT_FIELDS_BODY,
  selectionField: "plainBodySelection",
};

/**
 * The task's notes. In a live room they bind to `plain-body` with the other
 * people's carets; without one they are the form's controlled field, saved by
 * the autosave.
 */
export function TaskDescriptionField({
  value,
  placeholder,
  label,
  readOnly,
  onChange,
  onBlur,
}: {
  value: string;
  placeholder: string;
  label: string;
  readOnly: boolean;
  /** The autosave path, used only outside a room. */
  onChange: (value: string) => void;
  onBlur?: () => void;
}) {
  return (
    <CollabTextarea
      field={TASK_DESCRIPTION_FIELD}
      wrapperClassName="tasks-detail-view__notes-field note-detail-view__title-field"
      className="tasks-detail-view__notes note-detail-view__notes note-detail-view__body-start"
      value={value}
      readOnly={readOnly}
      onChange={onChange}
      onBlur={onBlur}
      placeholder={placeholder}
      aria-label={label}
      maxLength={TASK_DESCRIPTION_MAX_LENGTH}
      minRows={2}
      // Grows with the notes, however long: the pane scrolls, not the field.
      maxRows={Number.POSITIVE_INFINITY}
    />
  );
}
