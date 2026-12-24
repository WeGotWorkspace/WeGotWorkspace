import { useEffect, useMemo, useState } from "react";
import type { CalendarInvitee } from "@/lib/models/calendar-attendees";
import {
  fetchProjectPeople,
  inviteesWithProjectPeople,
  type ProjectPerson,
} from "@/lib/projects/project-people";

/** Long enough for one dialog's reads to share an answer; short enough that a new collaborator shows up. */
export const PROJECT_PEOPLE_MAX_AGE_MS = 10_000;

const cache = new Map<string, { at: number; people: Promise<ProjectPerson[]> }>();

/** One read per Project for a few seconds; a failed read (offline, removed) counts as nobody. */
export function readProjectPeople(projectId: string, now = Date.now()): Promise<ProjectPerson[]> {
  const hit = cache.get(projectId);
  if (hit && now - hit.at < PROJECT_PEOPLE_MAX_AGE_MS) return hit.people;
  const people = fetchProjectPeople(projectId).catch(() => [] as ProjectPerson[]);
  cache.set(projectId, { at: now, people });
  return people;
}

export function resetProjectPeopleCacheForTests(): void {
  cache.clear();
}

/**
 * The people inside the Project that bundles a collection (#2841), or none outside a Project.
 * Pickers inside the Project's items offer them on both sides.
 */
export function useProjectPeople(projectId: string | null | undefined): ProjectPerson[] {
  const [loaded, setLoaded] = useState<{ projectId: string; people: ProjectPerson[] } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void readProjectPeople(projectId).then((people) => {
      if (!cancelled) setLoaded({ projectId, people });
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  return projectId && loaded?.projectId === projectId ? loaded.people : NONE;
}

const NONE: ProjectPerson[] = [];

/** The invitee directory for an event in a Project calendar: see {@link inviteesWithProjectPeople}. */
export function useProjectInvitees(
  invitees: CalendarInvitee[],
  projectId: string | null | undefined,
): CalendarInvitee[] {
  const people = useProjectPeople(projectId);
  return useMemo(
    () => (people.length === 0 ? invitees : inviteesWithProjectPeople(invitees, people)),
    [invitees, people],
  );
}
