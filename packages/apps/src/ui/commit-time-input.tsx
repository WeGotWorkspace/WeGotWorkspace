import { useState, type ComponentProps } from "react";
import { Input } from "@/ui/input";

/**
 * A time field that applies what you type when you leave it (or press Enter). Forms that keep an
 * end after a start would otherwise fight the typing: "16:45" passes through "01:45" and the end
 * would be pushed back each time. Used by the event form and the working hours in Settings.
 */
export function CommitTimeInput({
  value,
  onCommit,
  ...props
}: Omit<ComponentProps<typeof Input>, "type" | "value" | "onChange" | "onBlur"> & {
  value: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft !== value && draft !== "") onCommit(draft);
    setDraft(null);
  };
  return (
    <Input
      {...props}
      type="time"
      variant="ghost"
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}
