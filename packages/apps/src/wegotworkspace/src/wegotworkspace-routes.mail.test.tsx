import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { wegotworkspaceMockRoutes } from "@/wegotworkspace/src/wegotworkspace-mock-routes";
import { createWeGotWorkspaceRouter } from "@/wegotworkspace/src/wegotworkspace-routes";

function mockDomApis() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      addEventListener: vi.fn(),
      removeListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function MailStandIn() {
  return <p>Mail workspace</p>;
}

describe("mail routes (#401)", () => {
  beforeEach(() => {
    cleanup();
    mockDomApis();
  });

  it("opens Mail at /mail", async () => {
    const history = createMemoryHistory({ initialEntries: ["/mail"] });
    const router = createWeGotWorkspaceRouter({
      mode: "mock",
      history,
      mockRoutes: { ...wegotworkspaceMockRoutes, mail: MailStandIn },
    });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("Mail workspace")).toBeTruthy();
    expect(history.location.pathname).toBe("/mail");
  });

  it("opens Mail from an older deeper /mail link", async () => {
    const history = createMemoryHistory({ initialEntries: ["/mail/inbox"] });
    const router = createWeGotWorkspaceRouter({
      mode: "mock",
      history,
      mockRoutes: { ...wegotworkspaceMockRoutes, mail: MailStandIn },
    });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("Mail workspace")).toBeTruthy();
  });

  it("shows the demo mailbox in mock mode", async () => {
    const history = createMemoryHistory({ initialEntries: ["/mail"] });
    const router = createWeGotWorkspaceRouter({
      mode: "mock",
      history,
      mockRoutes: wegotworkspaceMockRoutes,
    });
    render(<RouterProvider router={router} />);
    expect(
      await screen.findByRole("button", { name: "New email" }, { timeout: 10_000 }),
    ).toBeTruthy();
  });
});
