import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Tag } from "@/tag/src/tag";

/** Tag chips a list row shows; the rest collapse into a "+n" button that shows them all. */
const ROW_TAG_LIMIT = 2;

/**
 * The tags of a Drive or Docs row (#2402): two chips, and "+n" as a button that opens every
 * tag of the item as chips. View only: tags are changed in the Details panel, the Tags
 * dialog or the selection bar.
 */
export function DriveRowTags({
  tags,
  showAllLabel = (count) => `Show all ${count} tags`,
}: {
  tags: readonly string[];
  showAllLabel?: (count: number) => string;
}) {
  if (tags.length === 0) return null;
  const shown = tags.slice(0, ROW_TAG_LIMIT);
  const more = tags.length - shown.length;
  return (
    <span className="drive-row-tags" data-testid="drive-row-tags">
      {shown.map((tag) => (
        <Tag key={tag} label={tag} />
      ))}
      {more > 0 ? (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="drive-row-tags__more"
              aria-label={showAllLabel(tags.length)}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            >{`+${more}`}</button>
          </PopoverTrigger>
          <PopoverContent
            frost
            align="start"
            sideOffset={6}
            className="drive-row-tags__all"
            // A portal's events bubble through React to the row: keep them off it.
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {tags.map((tag) => (
              <Tag key={tag} label={tag} />
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
    </span>
  );
}
