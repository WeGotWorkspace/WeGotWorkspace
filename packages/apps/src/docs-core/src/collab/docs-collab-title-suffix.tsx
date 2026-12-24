import { Pencil } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DocsCollabPresenceChrome } from "@/text-editor-core/docs-collab/docs-collab-presence-chrome";
import type { DocsCollabPresenceProps } from "@/text-editor-core/docs-collab/docs-collab-presence";

type DocsCollabTitleSuffixProps = {
  renameLabel: string;
  /** Set when the reader may rename: the pencil sits on the name it changes. */
  onRename?: () => void;
  /** Who is in the document now; null before the collab session exists. */
  presence: DocsCollabPresenceProps | null;
};

/** After the document title: the rename pencil, then only the people in it now. */
export function DocsCollabTitleSuffix({
  renameLabel,
  onRename,
  presence,
}: DocsCollabTitleSuffixProps) {
  return (
    <>
      {onRename ? (
        <IconButton
          label={renameLabel}
          icon={<Pencil />}
          size="sm"
          variant="outline"
          className="docs-workspace__rename"
          onClick={onRename}
        />
      ) : null}
      {presence ? (
        <DocsCollabPresenceChrome
          variant="header"
          className="docs-workspace__header-presence"
          {...presence}
        />
      ) : null}
    </>
  );
}
