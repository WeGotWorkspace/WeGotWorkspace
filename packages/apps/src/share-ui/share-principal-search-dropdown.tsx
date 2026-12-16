import { useState, type ReactNode } from "react";
import { ExternalTag } from "@/tag/src/external-tag";
import { LoaderCircle } from "lucide-react";
import type { SharePrincipalKind } from "@/lib/sharing/collection-share";
import { SharePrincipalMark } from "@/share-ui/share-principal-mark";
import { noPeopleOrTeamsFoundCopy, shareLabels } from "@/share-ui/share-labels";
import { Popover, PopoverAnchor, PopoverContent } from "@/ui/popover";
import { cn } from "@/lib/utils";
import "@/share-ui/share-ui.css";

export type ShareSearchOption = {
  id: string;
  displayName: string;
  principalType: SharePrincipalKind;
  meta?: string;
  /** Someone from outside the organization: the External tag after the name (#2841). */
  external?: boolean;
};

type SharePrincipalSearchDropdownProps = {
  query: string;
  searching?: boolean;
  results: ShareSearchOption[];
  className?: string;
  emptyLabel?: string;
  listLabel?: string;
  minQueryLength?: number;
  /** Anchor element (typically the search input). */
  children: ReactNode;
  onSelect: (option: ShareSearchOption) => void;
};

export function SharePrincipalSearchDropdown({
  query,
  searching = false,
  results,
  className,
  emptyLabel = noPeopleOrTeamsFoundCopy,
  listLabel = shareLabels.teamSectionTitle,
  minQueryLength = 2,
  children,
  onSelect,
}: SharePrincipalSearchDropdownProps) {
  const trimmedQuery = query.trim();
  // `open` follows the query, so Escape needs its own state: it hides the list
  // for this query, and typing reopens it. The next Escape reaches the dialog.
  const [escapedQuery, setEscapedQuery] = useState<string | null>(null);
  const open =
    (trimmedQuery.length >= minQueryLength || searching) && escapedQuery !== trimmedQuery;

  return (
    <Popover open={open} modal={false}>
      <PopoverAnchor asChild>
        <div className="share-dialog__add-grant-field">{children}</div>
      </PopoverAnchor>
      {open ? (
        <PopoverContent
          align="start"
          side="bottom"
          sideOffset={0}
          collisionPadding={8}
          className={cn(
            "share-dialog z-[60] max-w-none border-0 bg-transparent p-0 shadow-none outline-none",
            "w-[var(--radix-popover-trigger-width)]",
            "data-[state=open]:animate-none data-[state=closed]:animate-none",
            "share-dialog__principal-search-dropdown",
            className,
          )}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={() => setEscapedQuery(trimmedQuery)}
        >
          {searching ? (
            <div
              className="share-principal-search-dropdown__state"
              role="status"
              aria-live="polite"
            >
              <LoaderCircle className="size-4 animate-spin" />
              <span>Searching…</span>
            </div>
          ) : results.length === 0 ? (
            <div className="share-principal-search-dropdown__state">{emptyLabel}</div>
          ) : (
            <div
              className="share-principal-search-dropdown__list"
              role="listbox"
              aria-label={listLabel}
            >
              {results.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="option"
                  className="share-principal-search-dropdown__option"
                  onMouseDown={(event) => {
                    // Keep focus on the input and avoid Dialog treating this as an outside dismiss.
                    event.preventDefault();
                    onSelect(entry);
                  }}
                >
                  <SharePrincipalMark
                    principalType={entry.principalType}
                    displayName={entry.displayName}
                    size="md"
                    className={
                      entry.principalType === "group"
                        ? "share-principal-search-dropdown__mark"
                        : undefined
                    }
                  />
                  <span className="share-principal-search-dropdown__name">{entry.displayName}</span>
                  {entry.external ? <ExternalTag external /> : null}
                  {entry.meta ? (
                    <span className="share-principal-search-dropdown__meta">{entry.meta}</span>
                  ) : null}
                </button>
              ))}
            </div>
          )}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
