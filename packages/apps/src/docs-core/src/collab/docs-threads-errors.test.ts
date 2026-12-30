import { describe, expect, it } from "vitest";
import { asThreadsError } from "@/lib/api/wgw/threads-jmap";
import { JmapMethodError, JmapRequestError } from "@/lib/jmap-client";
import {
  DocsThreadsRequestError,
  docsThreadsError,
  isDocsThreadsCannotCalculateChanges,
} from "./docs-threads-errors";

const methodError = (type: string) =>
  new JmapMethodError("ThreadEntry/queryChanges", "c1", { type, description: "gone" });

describe("Docs threads errors over JMAP (#3224)", () => {
  it("keeps cannotCalculateChanges as the code, with a 400", () => {
    const error = asThreadsError(methodError("cannotCalculateChanges"), docsThreadsError);

    expect(error).toBeInstanceOf(DocsThreadsRequestError);
    expect(error).toMatchObject({ status: 400, code: "cannotCalculateChanges", detail: "gone" });
    expect(isDocsThreadsCannotCalculateChanges(error)).toBe(true);
  });

  it("starts over on tooManyChanges too", () => {
    const error = asThreadsError(methodError("tooManyChanges"), docsThreadsError);

    expect(isDocsThreadsCannotCalculateChanges(error)).toBe(true);
  });

  it("keeps the HTTP status of a failed request, without a code from a body that has none", () => {
    const error = asThreadsError(
      new JmapRequestError("JMAP request failed (502)", { status: 502 }),
      docsThreadsError,
    );

    expect(error).toMatchObject({ status: 502 });
    expect(isDocsThreadsCannotCalculateChanges(error)).toBe(false);
  });

  it("does not treat other errors as an expired state", () => {
    expect(isDocsThreadsCannotCalculateChanges(new Error("cannotCalculateChanges"))).toBe(false);
    expect(isDocsThreadsCannotCalculateChanges(new DocsThreadsRequestError("m", 404))).toBe(false);
  });
});
