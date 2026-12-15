import { describe, expect, it } from "vitest";
import { ThreadRequestError } from "@/lib/models/thread-types";

describe("ThreadRequestError", () => {
  it("keeps the message, status and code", () => {
    const error = new ThreadRequestError("Not allowed", 403, "forbidden");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ThreadRequestError");
    expect(error.message).toBe("Not allowed");
    expect(error.status).toBe(403);
    expect(error.code).toBe("forbidden");
  });

  it("leaves the code empty when the server sends none", () => {
    expect(new ThreadRequestError("Gone", 404).code).toBeUndefined();
  });
});
