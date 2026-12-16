import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import {
  addProjectCollaborator,
  fetchProjectCollaborators,
  removeProjectCollaborator,
  type ProjectCollaborator,
} from "@/lib/projects/project-collaborators";
import { projectsLabels as labels } from "@/projects-ui/src/projects-labels";
import { GuestInviteSection, type GuestInviteRow } from "@/share-ui/guest-invite-section";

type ProjectCollaboratorsSectionProps = { projectId: string };

/**
 * People from outside on one Project (#2841 chunk G), for a team admin of its Team. The same
 * section as the Drive share dialog's; a collaborator always gets member rights minus
 * management, so there is no access to choose.
 */
export function ProjectCollaboratorsSection({ projectId }: ProjectCollaboratorsSectionProps) {
  const { showError } = useAppToast();
  const [list, setList] = useState<readonly ProjectCollaborator[]>([]);

  const fail = useCallback(
    (cause: unknown) =>
      showError(labels.collaboratorsFailed, {
        description: cause instanceof Error ? cause.message : undefined,
      }),
    [showError],
  );

  const reload = useCallback(async () => {
    try {
      setList(await fetchProjectCollaborators(projectId));
    } catch (cause) {
      fail(cause);
    }
  }, [fail, projectId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const rows = useMemo<GuestInviteRow[]>(
    () =>
      list.map((person) => ({
        key: person.username,
        name: person.displayName,
        // Until they sign in, an invited guest's name is the address they were invited at.
        subtitle:
          person.email && person.email.toLowerCase() !== person.displayName.toLowerCase()
            ? person.email
            : undefined,
        pending: person.status === "invited",
        email: person.email ?? undefined,
        onRemove: async () => {
          try {
            await removeProjectCollaborator(projectId, person.username);
            await reload();
            return true;
          } catch (cause) {
            fail(cause);
            return false;
          }
        },
      })),
    [fail, list, projectId, reload],
  );

  return (
    <GuestInviteSection
      description={labels.collaboratorsHint}
      rows={rows}
      removeLabel={labels.removeCollaborator}
      onInvite={async (email) => {
        try {
          const added = await addProjectCollaborator(projectId, email);
          await reload();
          return { email, mailed: added.invitationMailed };
        } catch (cause) {
          fail(cause);
          return null;
        }
      }}
    />
  );
}
