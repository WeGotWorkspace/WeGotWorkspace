import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const external = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/api/wgw/external-account", () => ({ isExternalAccount: () => external.value }));

import { ExternalTag } from "@/tag/src/external-tag";

afterEach(() => {
  cleanup();
  external.value = false;
});

describe("ExternalTag", () => {
  it("marks a guest or someone from another workspace for a colleague", () => {
    render(
      <>
        <ExternalTag username="gst-abc" />
        <ExternalTag username="fed-xyz" />
      </>,
    );
    expect(screen.getAllByText("External")).toHaveLength(2);
  });

  it("leaves colleagues unmarked, unless the list already knows", () => {
    render(<ExternalTag username="gina" />);
    expect(screen.queryByText("External")).toBeNull();
    render(<ExternalTag username="gina" external />);
    expect(screen.getByText("External")).toBeTruthy();
  });

  it("shows nothing to someone from outside", () => {
    external.value = true;
    render(<ExternalTag username="gst-abc" />);
    expect(screen.queryByText("External")).toBeNull();
  });
});
