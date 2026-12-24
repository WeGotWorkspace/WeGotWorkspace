import { beforeEach, describe, expect, it, vi } from "vitest";
import { wgwFetch } from "@/lib/api/wgw/http";
import { loadMailSettingsAccounts } from "@/lib/api/wgw/mail-settings-accounts";

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch: vi.fn(),
  wgwLiveApiEnabled: () => true,
}));

const MAIL = "urn:ietf:params:jmap:mail";
const META = "https://wegotworkspace.org/jmap/mail-account";

describe("loadMailSettingsAccounts", () => {
  beforeEach(() => vi.mocked(wgwFetch).mockReset());

  it("lists the mail accounts of the JMAP session, own mailbox first", async () => {
    vi.mocked(wgwFetch).mockResolvedValue(
      Response.json({
        accounts: {
          "mail-team": {
            name: "team@x.example",
            isPersonal: false,
            accountCapabilities: {
              [MAIL]: {},
              [META]: { kind: "team", teamSlug: "team", teamName: "Team", email: "team@x.example" },
            },
          },
          "drive-1": { name: "Drive", isPersonal: true, accountCapabilities: {} },
          "mail-own": {
            name: "me@x.example",
            isPersonal: true,
            accountCapabilities: { [MAIL]: {}, [META]: { kind: "personal", displayName: "Me" } },
          },
        },
      }),
    );
    const accounts = await loadMailSettingsAccounts();
    expect(accounts.map((account) => [account.id, account.kind, account.name])).toEqual([
      ["mail-own", "personal", "Me"],
      ["mail-team", "team", "Team"],
    ]);
    expect(wgwFetch).toHaveBeenCalledWith("/jmap/session", expect.anything());
  });

  it("throws when the session cannot be read", async () => {
    vi.mocked(wgwFetch).mockResolvedValue(new Response(null, { status: 503 }));
    await expect(loadMailSettingsAccounts()).rejects.toThrow("503");
  });
});
