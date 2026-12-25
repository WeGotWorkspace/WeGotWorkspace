import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergePathsFromSource, UNSHIPPED_PATHS } from "./build-openapi-built-json.mjs";

describe("mergePathsFromSource", () => {
  it("takes every path from the contract source", () => {
    const built = { paths: { "/tasks": { get: { summary: "old" } } } };
    mergePathsFromSource(built, { paths: { "/tasks": { get: { summary: "new" } } } });
    assert.deepEqual(built.paths, { "/tasks": { get: { summary: "new" } } });
  });

  it("drops a path that is only in the built file", () => {
    const built = { paths: { "/tasks": { get: {} }, "/drive/getdir": { post: {} } } };
    mergePathsFromSource(built, { paths: { "/tasks": { get: {} } } });
    assert.deepEqual(Object.keys(built.paths), ["/tasks"]);
  });

  it("keeps a built-only path on the unshipped list", () => {
    const unshipped = "/test/unshipped";
    UNSHIPPED_PATHS.add(unshipped);
    try {
      const built = { paths: { [unshipped]: { get: {} } } };
      mergePathsFromSource(built, { paths: {} });
      assert.deepEqual(Object.keys(built.paths), [unshipped]);
    } finally {
      UNSHIPPED_PATHS.delete(unshipped);
    }
  });
});
