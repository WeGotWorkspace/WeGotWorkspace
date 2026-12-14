import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useDocsHomeServerRows } from "@/docs-core/src/use-docs-home-server-rows";
import type { DriveAPIOperations } from "@/lib/files/drive-types";

type DocsHomeServerRowsOperations = Pick<
  DriveAPIOperations,
  "listStars" | "listEntriesByPaths" | "listDirectory"
>;

const entry = {
  type: "file" as const,
  path: "/users/alice/Client/Brief.md",
  name: "Brief.md",
  size: 33,
  time: 1,
  permissions: 0,
};

describe("useDocsHomeServerRows", () => {
  it("reads Starred again once the username is known, so a shared file names its owner", async () => {
    const operations = {
      listStars: vi.fn(async () => ["/users/alice/Client/Brief.md"]),
      listEntriesByPaths: vi.fn(async () => [entry]),
      listDirectory: vi.fn(),
    };
    const { result, rerender } = renderHook(
      ({ username }: { username: string }) =>
        useDocsHomeServerRows({
          enabled: true,
          searchOnly: false,
          username,
          view: { type: "starred" },
          query: "",
          operations: operations as unknown as DocsHomeServerRowsOperations,
          personalDriveLabel: "Personal",
        }),
      { initialProps: { username: "" } },
    );
    await waitFor(() => expect(result.current.files[0]?.location).toBe("Personal"));

    rerender({ username: "gst-guest" });
    await waitFor(() => expect(result.current.files[0]?.location).toBe("Shared by alice"));
    expect(operations.listStars).toHaveBeenCalledTimes(2);
  });
});
