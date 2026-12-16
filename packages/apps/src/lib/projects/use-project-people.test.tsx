import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarInvitee } from "@/lib/models/calendar-attendees";
import type { ProjectPerson } from "@/lib/projects/project-people";

const fetchProjectPeople = vi.fn<(projectId: string) => Promise<ProjectPerson[]>>();

vi.mock("@/lib/projects/project-people", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/projects/project-people")>()),
  fetchProjectPeople: (projectId: string) => fetchProjectPeople(projectId),
}));

const { readProjectPeople, resetProjectPeopleCacheForTests, useProjectInvitees } =
  await import("@/lib/projects/use-project-people");

const directory: CalendarInvitee[] = [
  { username: "dave", email: "dave@example.test", name: "Dave", sharesTeam: true },
];
const ann: ProjectPerson = {
  username: "fed-ann",
  displayName: "Ann",
  email: "ann@partner.test",
  origin: "federated",
};

describe("useProjectInvitees", () => {
  beforeEach(() => {
    resetProjectPeopleCacheForTests();
    fetchProjectPeople.mockReset();
  });
  afterEach(() => resetProjectPeopleCacheForTests());

  it("keeps the directory outside a Project and reads nothing", () => {
    const { result } = renderHook(() => useProjectInvitees(directory, null));
    expect(result.current).toBe(directory);
    expect(fetchProjectPeople).not.toHaveBeenCalled();
  });

  it("adds the Project's collaborators inside a Project", async () => {
    fetchProjectPeople.mockResolvedValue([ann]);
    const { result } = renderHook(() => useProjectInvitees(directory, "p1"));
    await waitFor(() =>
      expect(result.current.map((invitee) => invitee.username)).toEqual(["dave", "fed-ann"]),
    );
    expect(fetchProjectPeople).toHaveBeenCalledWith("p1");
  });

  it("treats a failed read as nobody", async () => {
    fetchProjectPeople.mockRejectedValue(new Error("offline"));
    await expect(readProjectPeople("p2")).resolves.toEqual([]);
  });

  it("shares one read per Project for a few seconds", async () => {
    fetchProjectPeople.mockResolvedValue([ann]);
    await readProjectPeople("p3", 1_000);
    await readProjectPeople("p3", 5_000);
    expect(fetchProjectPeople).toHaveBeenCalledTimes(1);
    await readProjectPeople("p3", 20_000);
    expect(fetchProjectPeople).toHaveBeenCalledTimes(2);
  });
});
