import { useMemo } from "react";
import type { MailUIData } from "@/lib/models/mail-types";
import type { ProjectFilterValue } from "@/lib/projects/project-filter";
import { selectedTeamSlug } from "@/lib/projects/project-match";
import { useProjects, type WorkspaceProject } from "@/lib/projects/projects-store";
import { useProjectFilter } from "@/lib/projects/use-project-filter";

/**
 * The mail the suite's Team/Project filter keeps (#818, #401). Projects are a filter on Teams and
 * have no mailbox of their own, so a Project keeps its Team's mailbox; a Team keeps its own;
 * Personal keeps the personal mailbox; All Teams keeps everything. The unified views (All
 * inboxes, Starred, …) then show only the mailboxes kept.
 */
export function mailDataInScope(
  data: MailUIData,
  filter: ProjectFilterValue,
  projects: readonly WorkspaceProject[],
): MailUIData {
  if (filter === "all") return data;
  const teamSlug = filter === "personal" ? null : selectedTeamSlug(filter, projects);
  if (filter !== "personal" && teamSlug === null) return data;
  const accounts = data.accounts.filter((account) =>
    filter === "personal"
      ? account.kind === "personal"
      : account.kind === "team" && account.teamId === teamSlug,
  );
  if (accounts.length === data.accounts.length) return data;
  const kept = new Set(accounts.map((account) => account.id));
  return {
    ...data,
    accounts,
    mailboxes: data.mailboxes.filter((mailbox) => kept.has(mailbox.accountId)),
    threads: data.threads.filter((thread) => kept.has(thread.accountId)),
  };
}

/** {@link mailDataInScope} with the suite filter of this browser. */
export function useMailProjectScope(data: MailUIData): MailUIData {
  const [filter] = useProjectFilter();
  const { projects } = useProjects();
  return useMemo(() => mailDataInScope(data, filter, projects), [data, filter, projects]);
}
