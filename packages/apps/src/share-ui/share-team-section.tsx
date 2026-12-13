import { useEffect, useId, useMemo, useState } from "react";
import { Users } from "lucide-react";
import type { DriveShareAtPath, DriveSharePrincipalEntry } from "@wgw/openapi-types/drive-types";
import { buttonVariants } from "@/button/src/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { ShareAccessCard } from "@/share-ui/share-access-card";
import { ShareDialogInput } from "@/share-ui/share-dialog-input";
import {
  SharePrincipalSearchDropdown,
  type ShareSearchOption,
} from "@/share-ui/share-principal-search-dropdown";
import { SHARE_UI_PERMISSIONS, type ShareUIPermission } from "@/lib/sharing/share-access-map";
import { formatSharePathLabel, noTeamYetCopy, shareLabels } from "@/share-ui/share-labels";
import { externalUsernames } from "@/share-ui/share-path-utils";
import { SharePrincipalRow } from "@/share-ui/share-principal-row";
import type { ShareMutations } from "@/share-ui/use-share-mutations";

type ShareTeamSectionProps = {
  atPath: DriveShareAtPath;
  mutations: ShareMutations;
  disabled?: boolean;
  permissions?: readonly ShareUIPermission[];
};

type PendingRemoval = {
  shareId: string;
  principal: string;
};

export function ShareTeamSection({
  atPath,
  mutations,
  disabled = false,
  permissions = SHARE_UI_PERMISSIONS,
}: ShareTeamSectionProps) {
  const groupGrants = useMemo(
    () => atPath.effectiveGrants.filter((grant) => grant.principalType === "group"),
    [atPath.effectiveGrants],
  );
  // People from outside have their own section (#2840); the Team list leaves them out.
  const directMemberAccess = useMemo(() => {
    const external = externalUsernames(atPath);
    return atPath.memberAccess.filter(
      (member) => member.viaGroup === null && !external.has(member.username),
    );
  }, [atPath]);
  const [query, setQuery] = useState("");
  const addFieldId = useId();
  const [results, setResults] = useState<DriveSharePrincipalEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [noTeam, setNoTeam] = useState(false);
  const { searchPrincipals } = mutations;

  // An empty search lists the viewer's own Teams; none means they are in no Team (#1924).
  useEffect(() => {
    let live = true;
    void searchPrincipals("")
      .then((entries) => {
        if (live) setNoTeam(!entries.some((entry) => entry.principalType === "group"));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [searchPrincipals]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      setSearching(true);
      void mutations
        .searchPrincipals(trimmed)
        .then((entries) => setResults(entries))
        .finally(() => setSearching(false));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [mutations, query]);

  const existingPrincipals = useMemo(() => {
    const principals = new Set<string>();
    for (const grant of atPath.effectiveGrants) {
      if (grant.principalType !== "email") principals.add(grant.principal);
    }
    for (const member of atPath.memberAccess) {
      principals.add(member.username);
    }
    return principals;
  }, [atPath.effectiveGrants, atPath.memberAccess]);

  const selectableResults = results.filter((entry) => !existingPrincipals.has(entry.principal));
  const searchOptions: ShareSearchOption[] = selectableResults.map((entry) => ({
    id: entry.principal,
    displayName: entry.displayName,
    principalType: entry.principalType,
    meta: entry.memberCount != null ? shareLabels.membersSuffix(entry.memberCount) : undefined,
  }));

  // One remove column for the whole list: rows that cannot be removed show it disabled.
  const reserveRemove =
    groupGrants.some((grant) => grant.source.inherited || Boolean(grant.removal)) ||
    directMemberAccess.some(
      (member) =>
        member.source.inherited || (Boolean(member.removal?.principal) && member.editable),
    );

  return (
    <>
      <ShareAccessCard
        htmlFor={addFieldId}
        icon={<Users aria-hidden />}
        title={shareLabels.teamSectionTitle}
        description={noTeam ? noTeamYetCopy : shareLabels.teamSectionHint}
        addControl={
          <SharePrincipalSearchDropdown
            query={query}
            searching={searching}
            results={searchOptions}
            emptyLabel={noTeam ? noTeamYetCopy : undefined}
            onSelect={(option) => {
              const entry = selectableResults.find((row) => row.principal === option.id);
              if (!entry) return;
              void mutations.addTeamGrant(entry, "view").then(() => setQuery(""));
            }}
          >
            <ShareDialogInput
              id={addFieldId}
              value={query}
              disabled={disabled}
              placeholder={shareLabels.addTeamGrantPlaceholder}
              className="share-dialog__add-grant-input"
              onChange={(event) => setQuery(event.target.value)}
            />
          </SharePrincipalSearchDropdown>
        }
      >
        {groupGrants.map((grant) => {
          const inherited = grant.source.inherited;
          return (
            <SharePrincipalRow
              key={grant.principal}
              principalType="group"
              displayName={grant.displayName ?? formatSharePathLabel(grant.principal)}
              subtitle={shareLabels.membersSuffix(grant.memberCount ?? 0)}
              inheritedFromPath={inherited ? grant.source.sharePath : undefined}
              access={grant.access}
              editable={Boolean(grant.removal) && !inherited}
              removeDisabled={disabled}
              reserveRemove={reserveRemove}
              permissions={permissions}
              onAccessChange={(next) => {
                if (!grant.removal) return;
                void mutations.updateGrantAccess(
                  grant.removal.shareId,
                  grant.removal.principal ?? grant.principal,
                  next,
                );
              }}
              onRemove={
                grant.removal && !inherited
                  ? () => {
                      setPendingRemoval({
                        shareId: grant.removal!.shareId,
                        principal: grant.removal!.principal ?? grant.principal,
                      });
                    }
                  : undefined
              }
            />
          );
        })}

        {directMemberAccess.map((member) => {
          const inherited = member.source.inherited;
          const subtitle = inherited
            ? member.username
            : member.viaGroup
              ? shareLabels.viaGroup(formatSharePathLabel(member.viaGroup))
              : member.username;

          return (
            <SharePrincipalRow
              key={member.username}
              principalType="user"
              displayName={member.displayName}
              subtitle={subtitle}
              inheritedFromPath={inherited ? member.source.sharePath : undefined}
              access={member.access}
              editable={member.editable && !inherited}
              editHint={member.editHint}
              removeDisabled={disabled}
              reserveRemove={reserveRemove}
              permissions={permissions}
              onAccessChange={(next) => {
                if (!member.removal?.principal) return;
                void mutations.updateGrantAccess(
                  member.removal.shareId,
                  member.removal.principal,
                  next,
                );
              }}
              onRemove={
                member.removal?.principal && member.editable && !inherited
                  ? () => {
                      setPendingRemoval({
                        shareId: member.removal!.shareId,
                        principal: member.removal!.principal!,
                      });
                    }
                  : undefined
              }
            />
          );
        })}
      </ShareAccessCard>

      <AlertDialog
        open={!!pendingRemoval}
        onOpenChange={(open) => !open && setPendingRemoval(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{shareLabels.removeGrantTitle}</AlertDialogTitle>
            <AlertDialogDescription>{shareLabels.removeGrantConfirm}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{shareLabels.confirmCancel}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                if (!pendingRemoval) return;
                void mutations.updateGrantAccess(
                  pendingRemoval.shareId,
                  pendingRemoval.principal,
                  null,
                );
                setPendingRemoval(null);
              }}
            >
              {shareLabels.confirmContinue}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
