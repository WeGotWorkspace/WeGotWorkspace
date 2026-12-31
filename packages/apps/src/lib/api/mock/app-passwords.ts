import { MOCK_SIGN_IN } from "@/lib/api/mock/sign-in";
import {
  AppPasswordThrottledError,
  type AppPassword,
  type AppPasswordCreateScope,
  type AppPasswordOperations,
} from "@/lib/api/wgw/app-passwords";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

/** The account password the mock accepts; `wrong` is refused, `throttled` trips the limit. */
export const MOCK_ACCOUNT_PASSWORD = "storybook-dev";

export const MOCK_APP_PASSWORDS: AppPassword[] = [
  {
    id: "8",
    name: "Backup laptop",
    createdAt: "2026-12-01T07:00:00Z",
    lastUsedAt: null,
    lastUsedClient: null,
    scope: { apps: null, owner: "group-design", ownerName: "Design" },
    available: true,
  },
  {
    id: "7",
    name: "Mac Contacts",
    createdAt: "2026-11-24T10:00:00Z",
    lastUsedAt: "2026-12-01T08:00:00Z",
    lastUsedClient: "Mac OS X/26.1 AddressBook/2250",
    scope: { apps: ["contacts"], owner: "personal", ownerName: "Personal" },
    available: true,
  },
  {
    id: "6",
    name: "Design contacts",
    createdAt: "2026-11-30T09:30:00Z",
    lastUsedAt: "2026-12-01T07:10:00Z",
    lastUsedClient: "Mac OS X/26.1 AddressBook/2250",
    scope: { apps: ["contacts"], owner: "group-design", ownerName: "Design" },
    available: true,
  },
  {
    id: "5",
    name: "Old project contacts",
    createdAt: "2026-11-20T12:00:00Z",
    lastUsedAt: null,
    lastUsedClient: null,
    scope: { apps: ["contacts"], owner: "group-old-project", ownerName: null },
    available: false,
  },
  {
    id: "4",
    name: "iPhone calendar",
    createdAt: "2026-11-12T08:14:00Z",
    lastUsedAt: "2026-11-19T07:52:00Z",
    lastUsedClient: "iOS/18.1 (22B83) dataaccessd/1.0",
    scope: { apps: ["calendar", "tasks"], owner: null, ownerName: null },
    available: true,
  },
  {
    id: "3",
    name: "Notes on the laptop",
    createdAt: "2026-11-05T09:00:00Z",
    lastUsedAt: "2026-11-17T18:20:00Z",
    lastUsedClient: "Notes/4.11",
    scope: { apps: ["notes"], owner: null, ownerName: null },
    available: true,
  },
  {
    id: "2",
    name: "Thunderbird on the laptop",
    createdAt: "2026-10-30T16:02:00Z",
    lastUsedAt: "2026-11-18T21:40:00Z",
    lastUsedClient: "Thunderbird/128.4",
    scope: { apps: null, owner: null, ownerName: null },
    available: true,
  },
  {
    id: "1",
    name: "Android contacts",
    createdAt: "2026-06-03T10:00:00Z",
    lastUsedAt: null,
    lastUsedClient: null,
    scope: { apps: ["contacts"], owner: null, ownerName: null },
    available: true,
  },
];

function mockPlaintext(): string {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => letters[byte % letters.length]).join("");
}

/**
 * In-memory stand-in for the `AppPassword` JMAP methods with the server's rules: create
 * needs the account password (403 `current_password_invalid` otherwise, 429 for `throttled`), or
 * with two-factor on the mock code (403 `mfa_code_invalid` otherwise),
 * the plaintext comes back once, a `scope` is stored and returned on the summary, the newest is listed first. `failList` makes the list fail.
 */
export function createMockAppPasswordOperations(
  initial: AppPassword[] = [],
  options: { failList?: boolean; latencyMs?: number } = {},
): AppPasswordOperations {
  let rows = [...initial];
  let nextId = rows.reduce((max, row) => Math.max(max, Number(row.id)), 0) + 1;
  const wait = () =>
    options.latencyMs ? new Promise((resolve) => setTimeout(resolve, options.latencyMs)) : null;
  const add = (name: string, scope?: AppPasswordCreateScope) => {
    const appPassword: AppPassword = {
      id: String(nextId++),
      name: name.trim(),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      lastUsedClient: null,
      scope: {
        apps: scope?.apps ?? null,
        owner: scope?.owner ?? null,
        ownerName: null,
      },
      available: true,
    };
    rows = [appPassword, ...rows];
    return { ...appPassword, password: mockPlaintext() };
  };
  return {
    list: async () => {
      await wait();
      if (options.failList) throw new WgwRequestError("GET failed (500)", 500);
      return [...rows];
    },
    create: async (input) => {
      await wait();
      const { name, scope } = input;
      if ("code" in input) {
        if (input.code === MOCK_SIGN_IN.throttledCode) {
          throw new AppPasswordThrottledError("Too many attempts", 900, "throttled");
        }
        if (input.code !== MOCK_SIGN_IN.code) {
          throw new WgwRequestError("Code is incorrect.", 403, "mfa_code_invalid");
        }
        return add(name, scope);
      }
      const { currentPassword } = input;
      if (currentPassword === "throttled") {
        throw new AppPasswordThrottledError("Too many attempts", 600, "throttled");
      }
      if (currentPassword !== MOCK_ACCOUNT_PASSWORD) {
        throw new WgwRequestError(
          "Current password is incorrect.",
          403,
          "current_password_invalid",
        );
      }
      return add(name, scope);
    },
    revoke: async (id) => {
      await wait();
      rows = rows.filter((row) => row.id !== id);
    },
  };
}
