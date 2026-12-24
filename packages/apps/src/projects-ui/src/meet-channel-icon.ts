import { CalendarDays, Hash, Users, type LucideIcon } from "lucide-react";
import { isProjectCollection } from "@/lib/projects/project-match";
import type { MeetChannel } from "@/lib/models/meet-types";

/** A chat a Team owns (Team channel or the Team's named channel), not a Project channel or meeting. */
export function isTeamChat(channel: MeetChannel): boolean {
  return channel.kind === "channel" && channel.scope === "group" && !isProjectCollection(channel);
}

/**
 * The mark of a conversation, shared by its sidebar row and the main header: a meeting, a
 * Team chat, or a named channel (a Project channel is a hash on the Project's color wash). (A DM shows a presence dot.)
 */
export function meetChannelIcon(channel: MeetChannel): LucideIcon {
  if (channel.kind === "meeting") return CalendarDays;
  if (isProjectCollection(channel)) return Hash;
  if (isTeamChat(channel)) return Users;
  return Hash;
}
