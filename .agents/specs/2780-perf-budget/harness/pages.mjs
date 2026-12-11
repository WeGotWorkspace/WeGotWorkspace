const CHANNEL = process.env.CHANNEL ?? "chat-grp-6b62bbc013250b6a48fa4cc213a73422965a95ab";
const MEETING = process.env.MEETING ?? "kbjx-smsb-wm6l";
export const PAGES_FOR_TRACE = {
  home: "/overview",
  chat: `/meet/channels/${CHANNEL}`,
  meet: `/meet/meetings/${MEETING}`,
  docs: `/docs?file=${encodeURIComponent("users/admin/Quarterly plan.md")}`,
  calendar: "/calendar/week/2026-12-10",
  drive: "/drive",
};
