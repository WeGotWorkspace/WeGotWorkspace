import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WeGotWorkspaceLogout } from "@/wegotworkspace/src/wegotworkspace-logout";

const navigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
}));

describe("WeGotWorkspaceLogout", () => {
  beforeEach(() => {
    // The reachability probe answers: the server is up.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
  });

  afterEach(() => {
    cleanup();
    navigate.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("signs out immediately when nothing is unsynced", async () => {
    const completeLogout = vi.fn().mockResolvedValue("member_login");

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 0}
        isGuestSession={() => false}
        completeLogout={completeLogout}
      />,
    );

    await waitFor(() => expect(completeLogout).toHaveBeenCalledOnce());
    expect(navigate).toHaveBeenCalledWith({ to: "/login" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText("Signing out...")).toBeTruthy();
  });

  it("asks before discarding unsynced changes", async () => {
    const completeLogout = vi.fn().mockResolvedValue("member_login");
    Object.defineProperty(window.history, "length", { configurable: true, value: 2 });
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 2}
        isGuestSession={() => false}
        completeLogout={completeLogout}
      />,
    );

    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(
      screen.getByText("This device has 2 unsynced changes. They will be discarded."),
    ).toBeTruthy();
    expect(completeLogout).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(back).toHaveBeenCalledOnce();
    expect(completeLogout).not.toHaveBeenCalled();
  });

  it("returns home when cancel has no history entry to restore", async () => {
    const completeLogout = vi.fn().mockResolvedValue("member_login");
    Object.defineProperty(window.history, "length", { configurable: true, value: 1 });
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 1}
        isGuestSession={() => false}
        completeLogout={completeLogout}
      />,
    );

    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({ to: "/" });
    expect(completeLogout).not.toHaveBeenCalled();
  });

  it("discards unsynced changes after confirmation", async () => {
    const completeLogout = vi.fn().mockResolvedValue("member_login");

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 1}
        isGuestSession={() => false}
        completeLogout={completeLogout}
      />,
    );

    expect(
      await screen.findByText("This device has 1 unsynced change. It will be discarded."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(completeLogout).toHaveBeenCalledOnce());
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/login" }));
  });

  it("warns when the outbox count cannot be read", async () => {
    const completeLogout = vi.fn().mockResolvedValue("member_login");

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => {
          throw new Error("indexedDB blocked");
        }}
        isGuestSession={() => false}
        completeLogout={completeLogout}
      />,
    );

    expect(
      await screen.findByText("Unsynced changes on this device will be discarded."),
    ).toBeTruthy();
    expect(completeLogout).not.toHaveBeenCalled();
  });

  it("asks before signing out offline, even with nothing unsynced", async () => {
    const completeLogout = vi.fn().mockResolvedValue("member_login");

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 0}
        isGuestSession={() => false}
        isOnline={() => false}
        completeLogout={completeLogout}
      />,
    );

    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("Sign out while offline?")).toBeTruthy();
    expect(
      screen.getByText(
        "You're offline. Signing out clears this device, but the server cannot end your session. It stays valid until it expires.",
      ),
    ).toBeTruthy();
    expect(completeLogout).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(completeLogout).toHaveBeenCalledOnce());
  });

  it("probes reachability itself when navigator.onLine is stale", async () => {
    // A fresh /logout tab has no started connectivity hub, and the DevTools
    // service-worker offline toggle leaves navigator.onLine true.
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    const completeLogout = vi.fn().mockResolvedValue("member_login");

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 0}
        isGuestSession={() => false}
        completeLogout={completeLogout}
      />,
    );

    expect(await screen.findByText("Sign out while offline?")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ method: "HEAD" }),
    );
    expect(completeLogout).not.toHaveBeenCalled();
  });

  it("treats a probe that hangs as offline instead of waiting forever", async () => {
    // Captive portal or half-open TCP: the HEAD neither answers nor fails until aborted.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("The operation was aborted.", "AbortError")),
            );
          }),
      ),
    );
    const completeLogout = vi.fn().mockResolvedValue("member_login");

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 0}
        isGuestSession={() => false}
        completeLogout={completeLogout}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });

    expect(screen.getByText("Sign out while offline?")).toBeTruthy();
    expect(completeLogout).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("asks as offline when the reachability check itself throws", async () => {
    const completeLogout = vi.fn().mockResolvedValue("member_login");

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 0}
        isGuestSession={() => false}
        isOnline={async () => {
          throw new TypeError("Invalid URL");
        }}
        completeLogout={completeLogout}
      />,
    );

    expect(await screen.findByText("Sign out while offline?")).toBeTruthy();
    expect(completeLogout).not.toHaveBeenCalled();
  });

  it("names both the offline session and the unsynced changes", async () => {
    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={async () => 2}
        isGuestSession={() => false}
        isOnline={() => false}
        completeLogout={vi.fn().mockResolvedValue("member_login")}
      />,
    );

    expect(await screen.findByText("Discard unsynced changes?")).toBeTruthy();
    expect(screen.getByText(/You're offline\. Signing out clears this device/)).toBeTruthy();
    expect(screen.getByText(/This device has 2 unsynced changes\./)).toBeTruthy();
  });

  it("does not ask a guest share viewer to discard the member cache", async () => {
    const completeLogout = vi.fn().mockResolvedValue("guest_share");
    const countUnsyncedChanges = vi.fn(async () => 4);

    render(
      <WeGotWorkspaceLogout
        countUnsyncedChanges={countUnsyncedChanges}
        isGuestSession={() => true}
        completeLogout={completeLogout}
      />,
    );

    await waitFor(() => expect(completeLogout).toHaveBeenCalledOnce());
    expect(countUnsyncedChanges).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  describe("with files in the upload queue (#1522)", () => {
    it("warns, and Wait opens the Uploads view without signing out", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      render(
        <WeGotWorkspaceLogout
          countUnsyncedChanges={async () => 0}
          countQueuedUploads={async () => 3}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );

      expect(await screen.findByText("Uploads are not finished")).toBeTruthy();
      expect(
        screen.getByText(
          "3 files are still waiting to upload. Signing out removes them from this device, so they are not uploaded.",
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Wait" }));
      expect(navigate).toHaveBeenCalledWith({ to: "/drive", search: { view: "uploads" } });
      expect(completeLogout).not.toHaveBeenCalled();
    });

    it("signs out on Sign out anyway", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      render(
        <WeGotWorkspaceLogout
          countUnsyncedChanges={async () => 0}
          countQueuedUploads={async () => 1}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );

      expect(await screen.findByText(/1 file is still waiting to upload/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
      await waitFor(() => expect(completeLogout).toHaveBeenCalledOnce());
      expect(navigate).toHaveBeenCalledWith({ to: "/login" });
    });

    it("still names unsynced changes next to the uploads", async () => {
      render(
        <WeGotWorkspaceLogout
          countUnsyncedChanges={async () => 2}
          countQueuedUploads={async () => 2}
          isGuestSession={() => false}
          completeLogout={vi.fn().mockResolvedValue("member_login")}
        />,
      );

      expect(await screen.findByText("Uploads are not finished")).toBeTruthy();
      expect(screen.getByText(/This device has 2 unsynced changes\./)).toBeTruthy();
    });

    it("signs out without asking when the count fails and nothing else waits", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      render(
        <WeGotWorkspaceLogout
          countUnsyncedChanges={async () => 0}
          countQueuedUploads={async () => {
            throw new Error("blocked");
          }}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );

      await waitFor(() => expect(completeLogout).toHaveBeenCalledOnce());
    });
  });

  describe("shared device profile", () => {
    const plan = (
      over: Partial<import("@/lib/offline/core/shared-sign-out-plan").SharedSignOutPlan>,
    ) => ({
      outboxRows: 0,
      pendingCollabBodies: 0,
      inMemory: 0,
      queuedUploads: 0,
      unsent: 0,
      needsDialog: false,
      ...over,
    });

    it("always asks first, saying the saved files and data are deleted, even with nothing unsent", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      render(
        <WeGotWorkspaceLogout
          readProfile={() => "shared"}
          planSharedSignOut={async () => plan({})}
          countUnsyncedChanges={async () => 99}
          isOnline={() => true}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );
      expect(await screen.findByText("Sign out and clear this shared device?")).toBeTruthy();
      expect(
        screen.getByText("The files and data saved on this device are deleted when you sign out."),
      ).toBeTruthy();
      expect(completeLogout).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      await waitFor(() => expect(completeLogout).toHaveBeenCalledOnce());
    });

    it("Cancel on the always-shown shared dialog does not sign out", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      Object.defineProperty(window.history, "length", { configurable: true, value: 2 });
      vi.spyOn(window.history, "back").mockImplementation(() => undefined);
      render(
        <WeGotWorkspaceLogout
          readProfile={() => "shared"}
          planSharedSignOut={async () => plan({})}
          countUnsyncedChanges={async () => 0}
          isOnline={() => true}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );
      fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      expect(completeLogout).not.toHaveBeenCalled();
    });

    it("still asks while offline, and cancel does not sign out", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      Object.defineProperty(window.history, "length", { configurable: true, value: 2 });
      vi.spyOn(window.history, "back").mockImplementation(() => undefined);
      render(
        <WeGotWorkspaceLogout
          readProfile={() => "shared"}
          planSharedSignOut={async () => plan({})}
          isOnline={() => false}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );
      expect(await screen.findByRole("alertdialog")).toBeTruthy();
      expect(screen.getByText(/the server cannot end your session/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(completeLogout).not.toHaveBeenCalled();
    });

    it("shows one dialog with the counts when something is unsent or queued", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      render(
        <WeGotWorkspaceLogout
          readProfile={() => "shared"}
          planSharedSignOut={async () => plan({ unsent: 3, queuedUploads: 2, needsDialog: true })}
          isOnline={() => true}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );
      expect(await screen.findByRole("alertdialog")).toBeTruthy();
      expect(screen.getByText(/2 files are still waiting to upload/)).toBeTruthy();
      expect(screen.getByText(/3 unsynced changes/)).toBeTruthy();
      expect(completeLogout).not.toHaveBeenCalled();
    });

    it("asks instead of wiping when the plan cannot be counted", async () => {
      const completeLogout = vi.fn().mockResolvedValue("member_login");
      render(
        <WeGotWorkspaceLogout
          readProfile={() => "shared"}
          planSharedSignOut={async () => {
            throw new Error("idb down");
          }}
          isOnline={() => true}
          isGuestSession={() => false}
          completeLogout={completeLogout}
        />,
      );
      expect(await screen.findByRole("alertdialog")).toBeTruthy();
      expect(completeLogout).not.toHaveBeenCalled();
    });

    it("keeps today's prompt on an own profile that is offline", async () => {
      render(
        <WeGotWorkspaceLogout
          readProfile={() => "own"}
          countUnsyncedChanges={async () => 0}
          isOnline={() => false}
          isGuestSession={() => false}
          completeLogout={vi.fn()}
        />,
      );
      expect(await screen.findByRole("alertdialog")).toBeTruthy();
    });
  });
});
