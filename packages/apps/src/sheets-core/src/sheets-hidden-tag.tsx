import { Eye } from "lucide-react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { DetailFooterMenuTag } from "@/workspace-shell/src/detail-footer-menu-tag";

export type HiddenEntry = { id: string; /** "D" or "4" */ place: string; name?: string };

/** One footer chip for what is hidden (columns or rows); a menu shows one again, or all. */
export function SheetsHiddenTag({
  kind,
  entries,
  readOnly,
  onShow,
}: {
  kind: "column" | "row";
  entries: readonly HiddenEntry[];
  readOnly: boolean;
  onShow: (ids: string[]) => void;
}) {
  if (entries.length === 0) return null;
  const n = entries.length;
  const label = `${n.toLocaleString()} hidden ${kind}${n === 1 ? "" : "s"}`;
  const items: DropdownMenuEntry[] = [
    { type: "heading", id: "heading", label: kind === "column" ? "Hidden columns" : "Hidden rows" },
    ...entries.map((entry): DropdownMenuEntry => ({
      id: entry.id,
      label:
        kind === "column" ? (
          <>
            <span className="text-muted-foreground">{entry.place}</span>
            {` · ${entry.name || entry.place}`}
          </>
        ) : (
          `Row ${entry.place}`
        ),
      badge: <Eye aria-hidden className="size-4" />,
      disabled: readOnly,
      onClick: () => onShow([entry.id]),
    })),
    { type: "separator", id: "sep" },
    {
      id: "all",
      label: "Show all",
      disabled: readOnly,
      onClick: () => onShow(entries.map((e) => e.id)),
    },
  ];
  return (
    <DetailFooterMenuTag
      label={label}
      ariaLabel={`${label}, choose which to show`}
      items={items}
      testId={`sheets-hidden-${kind}s`}
    />
  );
}
