import { useMemo } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { sheetsShortcutGroups, type ShortcutGroup } from "@/sheets-core/src/sheets-shortcuts";

export type SheetsShortcutsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Defaults to this platform's list (⌘ on a Mac). */
  groups?: ShortcutGroup[];
  labels?: SheetsLabels;
  /** Where the keyboard goes when the list closes (Radix aims at a trigger there may not be). */
  onReturnFocus?: () => void;
};

/** Every key the Sheets app answers, in groups (⌘/ or the keyboard button in the header). */
export function SheetsShortcutsDialog({
  open,
  onOpenChange,
  groups,
  labels = sheetsLabels,
  onReturnFocus,
}: SheetsShortcutsDialogProps) {
  const list = useMemo(() => groups ?? sheetsShortcutGroups(), [groups]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sheets-shortcuts-dialog"
        // Radix focuses the first tabbable element: the scrolling list, which then shows its
        // focus ring as if it were a field. Focus the dialog itself; Tab still reaches the list.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!onReturnFocus) return;
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{labels.shortcutsTitle}</DialogTitle>
          <DialogDescription>{labels.shortcutsDescription}</DialogDescription>
        </DialogHeader>
        <div
          className="sheets-shortcuts-dialog__groups"
          role="region"
          aria-label={labels.shortcutsTitle}
          tabIndex={0}
        >
          {list.map((group) => (
            <section
              key={group.id}
              className="sheets-shortcuts-dialog__group"
              aria-labelledby={`sheets-shortcuts-${group.id}`}
            >
              <h3 id={`sheets-shortcuts-${group.id}`} className="sheets-shortcuts-dialog__title">
                {group.title}
              </h3>
              <dl className="sheets-shortcuts-dialog__list">
                {group.rows.map((row) => (
                  <div key={row.label} className="sheets-shortcuts-dialog__row">
                    <dt>{row.label}</dt>
                    <dd>
                      {row.keys.map((key) => (
                        <kbd key={key} className="sheets-shortcuts-dialog__kbd">
                          {key}
                        </kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
