import { Loader2, Send } from "lucide-react";
import { IconButton, type IconButtonProps } from "@/button/src/icon-button";

export type ComposerSendButtonProps = Omit<
  IconButtonProps,
  "label" | "icon" | "variant" | "size"
> & {
  label?: string;
  /** A check runs before the send: the icon spins and the button reads busy. */
  busy?: boolean;
};

/** The suite send button: Meet, Tasks and Docs composers all submit with this one. */
export function ComposerSendButton({
  label = "Send",
  busy = false,
  ...rest
}: ComposerSendButtonProps) {
  return (
    <IconButton
      label={label}
      icon={busy ? <Loader2 className="animate-spin" /> : <Send />}
      size="md"
      variant="ghost"
      aria-busy={busy || undefined}
      {...rest}
    />
  );
}
