import { describe, expect, it } from "vitest";
import type { CalendarInvitee } from "@/lib/models/calendar-attendees";
import {
  inviteesWithProjectPeople,
  isExternalPerson,
  mentionPrincipalsFor,
  type ProjectPerson,
} from "@/lib/projects/project-people";

const directory: CalendarInvitee[] = [
  { username: "bob", email: "bob@example.test", name: "Bob", sharesTeam: true },
  { username: "dave", email: "dave@example.test", name: "Dave", sharesTeam: true },
];

const people: ProjectPerson[] = [
  { username: "bob", displayName: "Bob", email: "bob@example.test", origin: "local" },
  { username: "dave", displayName: "Dave", email: "dave@example.test", origin: "local" },
  { username: "fed-ann", displayName: "Ann", email: "ann@partner.test", origin: "federated" },
  { username: "gst-abc", displayName: "Gus", email: null, origin: "guest" },
];

describe("inviteesWithProjectPeople", () => {
  it("adds a collaborator with an address for a member, never for DMs or shares", () => {
    expect(inviteesWithProjectPeople(directory, people)).toEqual([
      ...directory,
      {
        username: "fed-ann",
        email: "ann@partner.test",
        name: "Ann",
        sharesTeam: false,
        projectCollaborator: true,
      },
    ]);
  });

  it("tags only external people, not Team members added for a collaborator", () => {
    const tagged = inviteesWithProjectPeople([], people).filter((i) => i.projectCollaborator);
    expect(tagged.map((invitee) => invitee.username)).toEqual(["fed-ann"]);
  });

  it("tags an external person the directory already lists", () => {
    const listed: CalendarInvitee[] = [
      { username: "fed-ann", email: "ann@partner.test", name: "Ann", sharesTeam: false },
    ];
    expect(inviteesWithProjectPeople(listed, [people[2]])).toEqual([
      { ...listed[0], projectCollaborator: true },
    ]);
  });

  it("gives a collaborator with no directory of their own the Team members", () => {
    expect(inviteesWithProjectPeople([], people).map((invitee) => invitee.username)).toEqual([
      "bob",
      "dave",
      "fed-ann",
    ]);
  });

  it("leaves out a guest without an address and anyone already listed by username or email", () => {
    const listed: CalendarInvitee[] = [
      { username: "ann-alias", email: "ANN@partner.test", name: "Ann", sharesTeam: true },
    ];
    expect(inviteesWithProjectPeople(listed, people).map((invitee) => invitee.username)).toEqual([
      "ann-alias",
      "bob",
      "dave",
    ]);
  });

  it("returns the directory unchanged outside a Project", () => {
    expect(inviteesWithProjectPeople(directory, [])).toEqual(directory);
  });
});

describe("isExternalPerson", () => {
  it("marks guests and federated users, not local people", () => {
    expect(people.map(isExternalPerson)).toEqual([false, false, true, true]);
  });
});

describe("mentionPrincipalsFor", () => {
  const dir = [{ id: "dave", displayName: "Dave" }];

  it("offers a Project channel's people, collaborators and guests included", () => {
    expect(mentionPrincipalsFor(dir, "p1", people)).toEqual([
      { id: "bob", displayName: "Bob" },
      { id: "dave", displayName: "Dave" },
      { id: "fed-ann", displayName: "Ann" },
      { id: "gst-abc", displayName: "Gus" },
    ]);
  });

  it("gives a collaborator the Team's members although their directory is empty", () => {
    const names = mentionPrincipalsFor([], "p1", people).map((principal) => principal.id);
    expect(names).toContain("bob");
    expect(names).toContain("dave");
  });

  it("keeps the directory outside a Project, so no collaborator is offered", () => {
    expect(mentionPrincipalsFor(dir, null, people)).toEqual(dir);
    expect(mentionPrincipalsFor(dir, undefined, people)).toEqual(dir);
  });
});
