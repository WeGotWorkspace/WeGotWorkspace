import { Button } from "@/button/src/button";
import {
  DOCS_FONTS,
  DOCS_LINE_HEIGHTS,
  docsFontLabel,
  docsFontLabels,
  docsLineHeightLabel,
  isDocsFont,
  isDocsLineHeight,
  type DocsFontChoice,
  type DocsFonts,
} from "@/lib/docs-fonts";
import type { DocsFontsState } from "@/lib/use-docs-fonts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { AutosaveStatusProvider, AutosaveStatusTag, useTrackAutosave } from "@/ui/autosave-status";

export type DocsFontsDialogProps = {
  state: DocsFontsState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

type Option = { value: string; label: string };

/** One setting: its own choice or Default (naming what the default is right now). */
function ChoiceRow<K extends keyof DocsFonts>({
  label,
  field,
  state,
  options,
  isValue,
  defaultLabel,
}: {
  label: string;
  field: K;
  state: DocsFontsState;
  options: readonly Option[];
  isValue: (value: unknown) => boolean;
  defaultLabel: string;
}) {
  const track = useTrackAutosave();
  const current: string = (state.own[field] as string | undefined) ?? "default";
  return (
    <FieldLabelRow layout="inline" label={label}>
      <Select
        value={current}
        onValueChange={(next) => {
          if (next === "default" || isValue(next)) {
            void track(() => state.setFont(field, next as DocsFontChoice<K>));
          }
        }}
      >
        <CollectionGhostSelectTrigger aria-label={label} label={<SelectValue />} />
        <SelectContent align="end">
          <SelectItem value="default">{`${docsFontLabels.fontDefault} (${defaultLabel})`}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldLabelRow>
  );
}

const FONT_OPTIONS: readonly Option[] = DOCS_FONTS.map((value) => ({
  value,
  label: docsFontLabel(value),
}));
const LINE_OPTIONS: readonly Option[] = DOCS_LINE_HEIGHTS.map((value) => ({
  value,
  label: docsLineHeightLabel(value),
}));
/**
 * How this document reads, from the bottom of the Text menu: the heading font, the body font and the body's line height. Choices apply as they are made
 * (kept on this device, per document); Default follows Docs settings.
 */
export function DocsFontsDialog({ state, open, onOpenChange }: DocsFontsDialogProps) {
  const { defaults } = state;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {/* Each choice is saved as it is made: the header shows Saving / Saved. */}
        <AutosaveStatusProvider>
          <DialogHeader end={<AutosaveStatusTag />}>
            <DialogTitle>{docsFontLabels.dialogTitle}</DialogTitle>
            <DialogDescription>{docsFontLabels.dialogDescription}</DialogDescription>
          </DialogHeader>

          <ChoiceRow
            label={docsFontLabels.settingsHeadingFont}
            field="headings"
            state={state}
            options={FONT_OPTIONS}
            isValue={isDocsFont}
            defaultLabel={docsFontLabel(defaults.headings)}
          />

          <ChoiceRow
            label={docsFontLabels.settingsBodyFont}
            field="body"
            state={state}
            options={FONT_OPTIONS}
            isValue={isDocsFont}
            defaultLabel={docsFontLabel(defaults.body)}
          />
          <ChoiceRow
            label={docsFontLabels.settingsBodyLineHeight}
            field="bodyLineHeight"
            state={state}
            options={LINE_OPTIONS}
            isValue={isDocsLineHeight}
            defaultLabel={docsLineHeightLabel(defaults.bodyLineHeight)}
          />

          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              {docsFontLabels.done}
            </Button>
          </DialogFooter>
        </AutosaveStatusProvider>
      </DialogContent>
    </Dialog>
  );
}
