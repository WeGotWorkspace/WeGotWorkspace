import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminSecurityConfirmDialog } from "@/admin-core/src/admin-security-confirm-dialog";
import { securityLabels as labels } from "@/admin-core/src/admin-security-labels";
import { AdminSecurityPane } from "@/admin-core/src/admin-security-pane";
import { useAdminSecurityPolicy } from "@/admin-core/src/use-admin-security-policy";
import {
  createMockAdminSecurityPolicyOperations,
  mockSecurityPolicy,
  mockSecurityPolicyImpact,
} from "@/lib/api/mock/admin-security-policy";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

afterEach(() => cleanup());

describe("useAdminSecurityPolicy", () => {
  it("asks before a stricter two-factor value and names the people it covers", async () => {
    const operations = createMockAdminSecurityPolicyOperations();
    const save = vi.spyOn(operations, "saveSecurityPolicy");
    const { result } = renderHook(() => useAdminSecurityPolicy(operations));
    await waitFor(() => expect(result.current.policy).not.toBeNull());

    act(() => result.current.chooseTwoFactor("everyone"));
    await waitFor(() => expect(result.current.confirm).not.toBeNull());
    expect(result.current.confirm?.kind).toBe("two_factor");
    expect(result.current.confirm?.people.map((p) => p.username)).toEqual([
      "alice",
      "bob",
      "carol",
    ]);
    expect(result.current.confirm?.deadline).not.toBeNull();
    expect(save).not.toHaveBeenCalled();

    act(() => result.current.applyConfirm());
    await waitFor(() => expect(result.current.policy?.twoFactor).toBe("everyone"));
    expect(save).toHaveBeenCalledWith({ twoFactor: "everyone" });
  });

  it("saves a looser value at once", async () => {
    const operations = createMockAdminSecurityPolicyOperations(
      mockSecurityPolicy({ twoFactor: "everyone", protocolSignIn: "off" }),
    );
    const { result } = renderHook(() => useAdminSecurityPolicy(operations));
    await waitFor(() => expect(result.current.policy).not.toBeNull());

    act(() => result.current.chooseTwoFactor("admins"));
    await waitFor(() => expect(result.current.policy?.twoFactor).toBe("admins"));
    act(() => result.current.chooseProtocol("app_passwords_only"));
    await waitFor(() => expect(result.current.policy?.protocolSignIn).toBe("app_passwords_only"));
    expect(result.current.confirm).toBeNull();
  });

  it("names everyone whose apps stop when DAV sign-in goes off, with no grace", async () => {
    const operations = createMockAdminSecurityPolicyOperations();
    const { result } = renderHook(() => useAdminSecurityPolicy(operations));
    await waitFor(() => expect(result.current.policy).not.toBeNull());

    act(() => result.current.chooseProtocol("off"));
    await waitFor(() => expect(result.current.confirm?.kind).toBe("dav_off"));
    expect(result.current.confirm?.people.map((p) => p.username)).toEqual(["bob", "dave"]);
    expect(result.current.confirm?.deadline).toBeNull();
  });

  it("shows the server's sentence when the admin has two-factor off", async () => {
    const operations = createMockAdminSecurityPolicyOperations();
    vi.spyOn(operations, "saveSecurityPolicy").mockRejectedValue(
      new WgwRequestError(
        "Turn on two-factor sign-in for your own account first.",
        409,
        "mfa_required_for_policy",
      ),
    );
    const { result } = renderHook(() => useAdminSecurityPolicy(operations));
    await waitFor(() => expect(result.current.policy).not.toBeNull());

    act(() => result.current.chooseTwoFactor("admins"));
    await waitFor(() => expect(result.current.confirm).not.toBeNull());
    act(() => result.current.applyConfirm());
    await waitFor(() => expect(result.current.error).toContain("Turn on two-factor"));
    expect(result.current.policy?.twoFactor).toBe("off");
  });

  it("refuses a grace period outside 0 to 90 days", async () => {
    const operations = createMockAdminSecurityPolicyOperations();
    const save = vi.spyOn(operations, "saveSecurityPolicy");
    const { result } = renderHook(() => useAdminSecurityPolicy(operations));
    await waitFor(() => expect(result.current.policy).not.toBeNull());

    act(() => result.current.saveGraceDays(91));
    act(() => result.current.saveGraceDays(1.5));
    expect(save).not.toHaveBeenCalled();
    act(() => result.current.saveGraceDays(0));
    await waitFor(() => expect(result.current.policy?.graceDays).toBe(0));
  });
});

describe("AdminSecurityPane", () => {
  it("shows who has not set up two-factor, their skips, and the account-password apps", () => {
    const policy = mockSecurityPolicy({
      twoFactor: "everyone",
      protocolSignIn: "app_passwords_only",
      twoFactorDeadline: "2026-12-29T09:00:00Z",
      protocolDeadline: "2026-12-29T09:00:00Z",
      affected: mockSecurityPolicyImpact("everyone", "app_passwords_only"),
      changes: [
        {
          actor: "alice",
          setting: "two_factor_policy",
          oldValue: "off",
          newValue: "everyone",
          at: "2026-12-22T09:00:00Z",
        },
      ],
    });
    render(
      <AdminSecurityPane
        operations={createMockAdminSecurityPolicyOperations(policy)}
        policy={policy}
      />,
    );

    expect(screen.getByText(/3 people have not set it up yet\. Skipping ends/)).toBeTruthy();
    expect(screen.getAllByText("Bob Builder").length).toBeGreaterThan(0);
    expect(screen.getByText(labels.skipped(2).trim(), { exact: false })).toBeTruthy();
    expect(screen.getByText(/signed in with an account password in the last 30 days/)).toBeTruthy();
    expect(screen.getByText(/Two-factor sign-in: Nobody/)).toBeTruthy();
  });

  it("offers the grace period as fixed choices and keeps a value set elsewhere", () => {
    const policy = mockSecurityPolicy({ graceDays: 10 });
    const { unmount } = render(
      <AdminSecurityPane
        operations={createMockAdminSecurityPolicyOperations(policy)}
        policy={policy}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Grace period" }).textContent).toContain("10 days");
    unmount();
    const standard = mockSecurityPolicy({ graceDays: 0 });
    render(
      <AdminSecurityPane
        operations={createMockAdminSecurityPolicyOperations(standard)}
        policy={standard}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Grace period" }).textContent).toContain(
      "Immediately",
    );
  });

  it("says it cannot read the policy without operations", () => {
    render(<AdminSecurityPane />);
    expect(screen.getByText(labels.loadFailed)).toBeTruthy();
  });
});

describe("AdminSecurityConfirmDialog", () => {
  it("lists the affected people by name", () => {
    render(
      <AdminSecurityConfirmDialog
        confirm={{
          kind: "app_passwords",
          values: { protocolSignIn: "app_passwords_only" },
          people: mockSecurityPolicyImpact("off", "app_passwords_only").davAccountPassword,
          deadline: "2026-12-29T09:00:00Z",
        }}
        onApply={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(screen.getByRole("heading", { name: labels.confirmAppPasswordsTitle })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Affected people" }).textContent).toContain(
      "Bob Builder",
    );
  });
});
