import {
  CALENDAR_INBOX_CAPABILITY,
  CALENDAR_SETTINGS_CAPABILITY,
  resetCalendarExtrasJmapClientForTests,
} from "@/lib/api/wgw/calendar-extras-jmap";

type Args = Record<string, unknown>;
export type FakeJmapCall = { name: string; args: Args };
/** Answers one method call: its response arguments, or `["error", args]` for a method error. */
export type FakeJmapHandler = (call: FakeJmapCall) => Args | ["error", Args];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * Test fixture: a JMAP server behind a mocked `wgwFetch`, for the calendar extras
 * (#3228). The session offers both capabilities on account `a1`; each method call
 * is recorded and answered by `handler`. Back-references are not resolved: a
 * handler sees `#ids` as sent.
 */
export function fakeCalendarExtrasServer(
  wgwFetch: { mockImplementation: (fn: (path: string, init?: RequestInit) => unknown) => unknown },
  handler: FakeJmapHandler,
) {
  resetCalendarExtrasJmapClientForTests();
  const calls: FakeJmapCall[] = [];
  wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/jmap/session") {
      return json(200, {
        capabilities: {
          "urn:ietf:params:jmap:core": {},
          "urn:ietf:params:jmap:calendars": {},
          [CALENDAR_INBOX_CAPABILITY]: {},
          [CALENDAR_SETTINGS_CAPABILITY]: {},
        },
        accounts: {},
        primaryAccounts: {
          [CALENDAR_INBOX_CAPABILITY]: "a1",
          [CALENDAR_SETTINGS_CAPABILITY]: "a1",
        },
        apiUrl: "/jmap/api",
        state: "s0",
      });
    }
    const body = JSON.parse(String(init?.body)) as { methodCalls: [string, Args, string][] };
    const methodResponses = body.methodCalls.map(([name, args, callId]) => {
      calls.push({ name, args });
      const answer = handler({ name, args });
      return Array.isArray(answer) ? [answer[0], answer[1], callId] : [name, answer, callId];
    });
    return json(200, { methodResponses, sessionState: "s0" });
  });
  return { calls };
}
