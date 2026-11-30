import {
  DocsPageSetupMenu,
  type DocsPageSetupMenuProps,
} from "@/docs-core/src/docs-page-setup-menu";
import { SourceSwitch, type SourceSwitchProps } from "@/ui/source-switch";

export type DocsFooterSourceToggle = SourceSwitchProps;

export type DocsFooterToolsProps = {
  pageSetup?: DocsPageSetupMenuProps;
  /** Left out for plain text: the document already is its source. */
  source?: DocsFooterSourceToggle;
};

/** Footer start: page size and source view sit with the document, not the title row. */
export function DocsFooterTools({ pageSetup, source }: DocsFooterToolsProps) {
  if (!pageSetup && !source) return null;
  return (
    <div className="docs-workspace__footer-tools">
      {pageSetup ? <DocsPageSetupMenu {...pageSetup} /> : null}
      {source ? <SourceSwitch {...source} /> : null}
    </div>
  );
}
