import { forwardRef, type ButtonHTMLAttributes } from "react";
import { Smile } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { useReactionNames } from "@/reaction-picker/src/reaction-names";
import { ReactionPicker, type ReactionPickerProps } from "@/reaction-picker/src/reaction-picker";
import "@/reaction-picker/src/reaction-chip.css";

export type ReactionChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  emoji: string;
  /** Who reacted (author ids): the count, and a tooltip with their names on hover. */
  reactors: readonly string[];
  /** Your own reaction: the ink as a hairline ring. */
  reacted: boolean;
};

/** One reaction on a message, comment or suggestion: emoji and count, a toggle. */
export const ReactionChip = forwardRef<HTMLButtonElement, ReactionChipProps>(function ReactionChip(
  { emoji, reactors, reacted, className, ...rest },
  ref,
) {
  const nameList = useReactionNames(reactors).join(", ");
  const chip = (
    <button
      ref={ref}
      type="button"
      className={cn("reaction-chip", className)}
      data-reacted={reacted ? "true" : "false"}
      aria-pressed={reacted}
      aria-label={`${emoji} ${reactors.length} ${nameList}`}
      {...rest}
    >
      <span className="reaction-chip__emoji" aria-hidden>
        {emoji}
      </span>
      <span className="reaction-chip__count">{reactors.length}</span>
    </button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {rest.disabled ? (
          // A disabled button takes no hover or focus: the wrapper carries both.
          <span className="reaction-chip__wrap" tabIndex={0}>
            {chip}
          </span>
        ) : (
          chip
        )}
      </TooltipTrigger>
      <TooltipContent>{nameList}</TooltipContent>
    </Tooltip>
  );
});

export type ReactionAddPickerProps = Omit<ReactionPickerProps, "trigger"> & {
  /** Accessible name of the add button. */
  label: string;
};

/** The suite "add a reaction" control: the smile chip that opens the emoji picker. */
export function ReactionAddPicker({ label, ...picker }: ReactionAddPickerProps) {
  return (
    <ReactionPicker
      {...picker}
      trigger={
        <button
          type="button"
          className="reaction-chip reaction-chip--add"
          aria-label={label}
          onClick={(event) => event.stopPropagation()}
        >
          <Smile className="reaction-chip__add-icon" aria-hidden />
        </button>
      }
    />
  );
}
