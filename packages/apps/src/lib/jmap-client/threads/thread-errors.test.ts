import { describe, expect, it } from "vitest";
import { JmapMethodError, JmapRequestError, JmapSetItemError } from "../core/errors.js";
import { threadFailure, threadMethodErrorStatus, threadSetErrorStatus } from "./thread-errors.js";

describe("threadSetErrorStatus (#3224)", () => {
  it.each([
    ["wgw:subjectMoved", 409, "subject_moved"],
    ["wgw:alreadyStored", 409, "already_stored"],
    ["wgw:threadFull", 409, "thread_full"],
    ["wgw:conflict", 409, "conflict"],
    ["notFound", 404, "not_found"],
    ["forbidden", 403, "forbidden"],
    ["tooLarge", 413, "payload_too_large"],
    ["serverFail", 500, "serverFail"],
    ["somethingNew", 400, "somethingNew"],
  ])("%s → %i %s", (type, status, code) => {
    expect(threadSetErrorStatus({ type })).toEqual({ status, code });
  });

  it("answers 422 for a refused emoji or parent, 400 for other properties", () => {
    expect(
      threadSetErrorStatus({ type: "invalidProperties", properties: ["toggleReaction"] }),
    ).toEqual({ status: 422, code: "invalidProperties" });
    expect(threadSetErrorStatus({ type: "invalidProperties", properties: ["parentId"] })).toEqual({
      status: 422,
      code: "invalidProperties",
    });
    expect(threadSetErrorStatus({ type: "invalidProperties", properties: ["body"] })).toEqual({
      status: 400,
      code: "invalidProperties",
    });
  });
});

describe("threadMethodErrorStatus", () => {
  it("reads an unseen subject as not found, like the REST 404", () => {
    expect(threadMethodErrorStatus("forbidden")).toEqual({ status: 404, code: "not_found" });
  });

  it("keeps the change errors by name", () => {
    expect(threadMethodErrorStatus("cannotCalculateChanges")).toEqual({
      status: 400,
      code: "cannotCalculateChanges",
    });
    expect(threadMethodErrorStatus("serverFail")).toEqual({ status: 500, code: "serverFail" });
  });
});

describe("threadFailure", () => {
  it("maps a set item error, a method error and a request error", () => {
    expect(
      threadFailure(new JmapSetItemError("create", "c1", { type: "wgw:threadFull" })),
    ).toMatchObject({ status: 409, code: "thread_full" });
    expect(
      threadFailure(new JmapMethodError("ThreadEntry/query", "c1", { type: "forbidden" })),
    ).toMatchObject({ status: 404, code: "not_found" });
    expect(
      threadFailure(
        new JmapRequestError("JMAP request failed (401)", {
          status: 401,
          detail: { code: "unauthorized" },
        }),
      ),
    ).toMatchObject({ status: 401, code: "unauthorized" });
    expect(threadFailure(new JmapRequestError("No response"))).toMatchObject({ status: 502 });
  });

  it("leaves a failure without an answer alone", () => {
    expect(threadFailure(new TypeError("Failed to fetch"))).toBeNull();
  });
});
