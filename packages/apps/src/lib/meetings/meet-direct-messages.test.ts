import { describe, expect, it } from "vitest";
import type { CollectionSharePrincipal } from "@/lib/sharing/collection-share";
import {
  findMeetDirectMessagePerson,
  isMeetDirectMessageChannelId,
  meetDirectMessageChannelId,
  meetDirectMessagePeople,
  meetDirectMessagePeopleInTeam,
  meetDirectMessagePrincipalId,
} from "@/lib/meetings/meet-direct-messages";

const directory: CollectionSharePrincipal[] = [
  { id: "ada.lovelace", displayName: "Ada Lovelace", principalType: "user" },
  { id: "grace.hopper", displayName: "Grace Hopper", principalType: "user" },
  { id: "demo.user", displayName: "Demo User", principalType: "user" },
  { id: "groups/editorial", displayName: "Editorial", principalType: "group" },
];

describe("meetDirectMessageChannelId", () => {
  it("prefixes directory user ids", () => {
    expect(meetDirectMessageChannelId("ada.lovelace")).toBe("dm:ada.lovelace");
    expect(isMeetDirectMessageChannelId("dm:ada.lovelace")).toBe(true);
    expect(isMeetDirectMessageChannelId("channel-general")).toBe(false);
    expect(meetDirectMessagePrincipalId("dm:ada.lovelace")).toBe("ada.lovelace");
    expect(meetDirectMessagePrincipalId("channel-general")).toBeNull();
  });
});

describe("meetDirectMessagePeople", () => {
  it("lists directory users, skips groups and the current user, and attaches fixture unread", () => {
    expect(
      meetDirectMessagePeople(directory, {
        excludeId: "demo.user",
        unreadByPrincipalId: { "ada.lovelace": 2, "grace.hopper": 0 },
      }),
    ).toEqual([
      {
        id: "ada.lovelace",
        displayName: "Ada Lovelace",
        channelId: "dm:ada.lovelace",
        unreadCount: 2,
      },
      {
        id: "grace.hopper",
        displayName: "Grace Hopper",
        channelId: "dm:grace.hopper",
      },
    ]);
  });

  it("offers a DM only to people who share a Team (an admin's directory lists everyone)", () => {
    const adminDirectory: CollectionSharePrincipal[] = [
      { id: "ada.lovelace", displayName: "Ada Lovelace", principalType: "user", sharesTeam: true },
      {
        id: "outsider",
        displayName: "Outside Person",
        principalType: "user",
        sharesTeam: false,
      },
    ];
    expect(meetDirectMessagePeople(adminDirectory).map((person) => person.id)).toEqual([
      "ada.lovelace",
    ]);
  });
});

describe("findMeetDirectMessagePerson", () => {
  it("resolves a selected dm channel id", () => {
    const people = meetDirectMessagePeople(directory, { excludeId: "demo.user" });
    expect(findMeetDirectMessagePerson(people, "dm:grace.hopper")?.displayName).toBe(
      "Grace Hopper",
    );
    expect(findMeetDirectMessagePerson(people, "channel-general")).toBeNull();
  });
});

describe("meetDirectMessagePeopleInTeam", () => {
  const people = [
    { id: "ada", displayName: "Ada", channelId: "dm:ada" },
    { id: "carol", displayName: "Carol", channelId: "dm:carol" },
  ];

  it("keeps only the Team's people under a Team or Project filter", () => {
    expect(meetDirectMessagePeopleInTeam(people, [{ username: "carol" }]).map((p) => p.id)).toEqual(
      ["carol"],
    );
  });

  it("keeps every DM while the members are unknown (no Team, loading, failed read)", () => {
    expect(meetDirectMessagePeopleInTeam(people, null)).toEqual(people);
  });
});
