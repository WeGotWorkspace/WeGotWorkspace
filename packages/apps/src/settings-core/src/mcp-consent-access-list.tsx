import { useId, type ReactNode } from "react";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem } from "@/ui/select";
import { workspaceAppIconInlineMarkup } from "@/lib/workspace-app-icon-svgs";
import {
  MCP_ACCESS_LEVEL_LABEL,
  MCP_CONSENT_GROUP_APP_ID,
  mcpAccessLevelsFor,
  mcpScopeIdsForAccess,
  type McpAccessLevel,
  type McpConsentGroup,
} from "@/settings-core/src/mcp-scope-labels";

import "./mcp-consent-access-list.css";

export type McpConsentAccessListProps = {
  groups: McpConsentGroup[];
  /** App label → chosen level. */
  levels: Record<string, McpAccessLevel>;
  onLevelChange?: (label: string, level: McpAccessLevel) => void;
  onSetAll?: (level: McpAccessLevel) => void;
  /** Name of the hidden inputs that carry the granted scope ids to a plain form post. */
  fieldName?: string;
  /** Show each level as text, with no dropdowns, no Set all and no form fields (Settings). */
  readOnly?: boolean;
};

const SET_ALL_LEVELS: McpAccessLevel[] = ["none", "read", "write"];

const SHARE_HINT = "Also share with workspace members";

function LevelItems({ levels }: { levels: McpAccessLevel[] }): ReactNode {
  return levels.map((level) => (
    <SelectItem key={level} value={level} textValue={MCP_ACCESS_LEVEL_LABEL[level]}>
      <span className="mcp-consent-access__option">
        {MCP_ACCESS_LEVEL_LABEL[level]}
        {level === "share" ? (
          <span className="mcp-consent-access__option-hint">{SHARE_HINT}</span>
        ) : null}
      </span>
    </SelectItem>
  ));
}

/**
 * What an assistant may reach, one quiet row per app: icon, name, and a ghost dropdown
 * (None / Read / Read & write, plus sharing for Drive). Rows are the suite's inline
 * `FieldLabelRow`; the dropdown is the ghost select. The chosen scopes ride along as hidden
 * inputs so the Blade twin posts the same fields.
 */
export function McpConsentAccessList({
  groups,
  levels,
  onLevelChange,
  onSetAll,
  fieldName = "scope[]",
  readOnly = false,
}: McpConsentAccessListProps): ReactNode {
  const titleId = `${useId()}-access-title`;
  return (
    <div className="mcp-consent-access">
      <div className="mcp-consent-access__head">
        <span className="mcp-consent-access__title" id={titleId}>
          Access
        </span>
        {readOnly ? null : (
          <Select onValueChange={(value) => onSetAll?.(value as McpAccessLevel)}>
            <CollectionGhostSelectTrigger
              className="mcp-consent-access__trigger"
              aria-label="Set all"
              label="Set all"
            />
            <SelectContent align="end">
              <LevelItems levels={SET_ALL_LEVELS} />
            </SelectContent>
          </Select>
        )}
      </div>
      <div role="group" aria-labelledby={titleId}>
        {groups.map((group) => {
          const level = levels[group.label] ?? "none";
          const appId = MCP_CONSENT_GROUP_APP_ID[group.label];
          return (
            <FieldLabelRow
              key={group.label}
              layout="inline"
              label={group.label}
              icon={
                appId ? (
                  <span
                    className="mcp-consent-access__app-icon"
                    aria-hidden
                    dangerouslySetInnerHTML={{ __html: workspaceAppIconInlineMarkup(appId) }}
                  />
                ) : undefined
              }
            >
              {readOnly ? (
                <span className="mcp-consent-access__static">{MCP_ACCESS_LEVEL_LABEL[level]}</span>
              ) : (
                <>
                  <Select
                    value={level}
                    onValueChange={(value) => onLevelChange?.(group.label, value as McpAccessLevel)}
                  >
                    <CollectionGhostSelectTrigger
                      className="mcp-consent-access__trigger"
                      aria-label={`${group.label} access`}
                      label={MCP_ACCESS_LEVEL_LABEL[level]}
                    />
                    <SelectContent align="end">
                      <LevelItems levels={mcpAccessLevelsFor(group)} />
                    </SelectContent>
                  </Select>
                  {mcpScopeIdsForAccess(group, level).map((id) => (
                    <input key={id} type="hidden" name={fieldName} value={id} />
                  ))}
                </>
              )}
            </FieldLabelRow>
          );
        })}
      </div>
    </div>
  );
}
