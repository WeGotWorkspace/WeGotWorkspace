import { useMemo } from "react";
import { isPersonalFilter } from "@/lib/projects/project-filter";
import { useProjectFilter, useSelectedProjectTeamSlug } from "@/lib/projects/use-project-filter";

/** The Team address book of a Team: `group-{slug}` (server-set id). */
export function teamAddressBookId(teamSlug: string): string {
  return `group-${teamSlug}`;
}

/**
 * Address books the Project filter hides (#818 C3). A Team or a selected Project keeps only
 * the owning Team's address book; Personal drops every Team address book (`group-*`) and
 * keeps the rest; All Teams hides nothing. Contacts, Calendar birthdays and Home share it.
 */
export function addressBooksHiddenByProject(
  books: ReadonlyArray<{ id: string }>,
  teamSlug: string | null,
  personal = false,
): ReadonlySet<string> {
  if (teamSlug !== null) {
    const keep = teamAddressBookId(teamSlug);
    return new Set(books.map((book) => book.id).filter((id) => id !== keep));
  }
  if (personal) {
    return new Set(books.map((book) => book.id).filter((id) => id.startsWith("group-")));
  }
  return new Set();
}

/** The address books the suite Project filter currently hides. */
export function useAddressBooksHiddenByProject(
  books: ReadonlyArray<{ id: string }>,
): ReadonlySet<string> {
  const teamSlug = useSelectedProjectTeamSlug();
  const [filter] = useProjectFilter();
  const personal = isPersonalFilter(filter);
  return useMemo(
    () => addressBooksHiddenByProject(books, teamSlug, personal),
    [books, teamSlug, personal],
  );
}
