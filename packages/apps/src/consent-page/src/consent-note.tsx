import { Info } from "lucide-react";
import type { ReactNode } from "react";

export type ConsentNoteProps = {
  title: ReactNode;
  message: ReactNode;
};

/**
 * A quiet note on a consent page: a small mark, a medium title, muted text. No box, no tint.
 * Mirrors `resources/views/consent/partials/notice.blade.php`.
 */
export function ConsentNote({ title, message }: ConsentNoteProps): ReactNode {
  return (
    <div className="consent-note" role="note">
      <Info className="consent-note__icon" aria-hidden />
      <p className="consent-note__text">
        <strong className="consent-note__title">{title}</strong> {message}
      </p>
    </div>
  );
}
