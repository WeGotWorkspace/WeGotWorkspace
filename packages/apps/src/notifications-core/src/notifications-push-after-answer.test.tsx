/** @vitest-environment jsdom */
// A fresh sign-in keeps push off until "Whose device is this?" is answered; an own device
// subscribes then, without a reload.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/projects/use-project-filter", () => ({ useSelectedProjectIds: () => null }));
vi.mock("@/lib/api/wgw/http", () => ({
  wgwHasAuthenticatedSession: vi.fn(() => true),
  wgwIsGuestSession: vi.fn(() => false),
}));
vi.mock("@/lib/api/wgw/notifications", () => ({
  listNotifications: vi.fn(async () => ({ list: [], unreadCount: 0 })),
  ackNotifications: vi.fn(),
  ackLocalNotifications: vi.fn(),
  fetchVapidPublicKey: vi.fn(),
  subscribePush: vi.fn(),
}));
vi.mock("@/lib/api/wgw/jmap-push", () => ({ defaultJmapPushHub: () => null }));
vi.mock("@/notifications-core/src/ensure-push-subscription", () => ({
  ensurePushPermissionAndSubscribe: vi.fn(async () => false),
}));

import { ensurePushPermissionAndSubscribe } from "@/notifications-core/src/ensure-push-subscription";
import { markDeviceAnswerPending, setDeviceProfile } from "@/lib/offline/core/storage-policy";
import { NotificationsProvider } from "@/notifications-core/src/notifications-provider";

describe("push after the device question", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(ensurePushPermissionAndSubscribe).mockClear();
  });
  afterEach(cleanup);

  it("subscribes once the pending question is answered own, and not for shared", () => {
    markDeviceAnswerPending();
    render(
      <NotificationsProvider>
        <span />
      </NotificationsProvider>,
    );
    const afterMount = vi.mocked(ensurePushPermissionAndSubscribe).mock.calls.length;
    act(() => {
      setDeviceProfile("shared");
    });
    expect(ensurePushPermissionAndSubscribe).toHaveBeenCalledTimes(afterMount);
    localStorage.clear();
    markDeviceAnswerPending();
    act(() => {
      setDeviceProfile("own");
    });
    expect(ensurePushPermissionAndSubscribe).toHaveBeenCalledTimes(afterMount + 1);
  });
});
