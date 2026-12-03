import { useEffect, useRef } from "react";
import { readNoteTitle } from "@/lib/collab/docs-collab-document-title";
import { TEXT_FIELDS_BODY, TEXT_FIELDS_TITLE } from "@/lib/collab/docs-collab-text-fields-shape";
import type { MailDraftRoom } from "@/lib/models/mail-types";
import type { MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { CollabTextField } from "@/text-editor-core/docs-collab/docs-collab-title-selection";

/** The subject and the text of a draft in a live room: the Y.Texts and their caret fields. */
export const MAIL_SUBJECT_FIELD: CollabTextField = {
  key: TEXT_FIELDS_TITLE,
  selectionField: "noteTitleSelection",
};
export const MAIL_BODY_FIELD: CollabTextField = {
  key: TEXT_FIELDS_BODY,
  selectionField: "plainBodySelection",
};

/**
 * In a live room the document is the truth for the subject and the text: whenever it changes
 * (yours or a colleague's) the draft follows, so autosave, Send and the Drafts list see the
 * same words. Everything else on the draft (recipients, files) stays the form's.
 */
export function useMailDraftRoomSync(
  room: MailDraftRoom | null | undefined,
  draft: MailComposeDraft,
  onChange: (draft: MailComposeDraft) => void,
): void {
  const latest = useRef({ draft, onChange });
  latest.current = { draft, onChange };
  useEffect(() => {
    if (!room) return;
    const project = () => {
      const { draft: current, onChange: change } = latest.current;
      const subject = readNoteTitle(room.ydoc, current.subject, MAIL_SUBJECT_FIELD.key);
      const body = readNoteTitle(room.ydoc, current.body, MAIL_BODY_FIELD.key);
      if (subject !== current.subject || body !== current.body)
        change({ ...current, subject, body });
    };
    room.ydoc.on("update", project);
    return () => room.ydoc.off("update", project);
  }, [room]);
}
