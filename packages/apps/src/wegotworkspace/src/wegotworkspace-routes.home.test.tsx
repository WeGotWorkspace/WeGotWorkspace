import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockWeGotWorkspaceRouter } from "@/wegotworkspace/src/wegotworkspace-mock-routes";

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

describe("home route", () => {
  beforeEach(() => {
    cleanup();
    mockDomApis();
  });

  it("opens the dashboard on its default view", async () => {
    const history = createMemoryHistory({ initialEntries: ["/"] });
    const router = createMockWeGotWorkspaceRouter(history);
    const { container } = render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(history.location.pathname).toBe("/overview");
    });
    await waitFor(() => {
      expect(container.querySelector(".dashboard")).not.toBeNull();
    });
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });
});
