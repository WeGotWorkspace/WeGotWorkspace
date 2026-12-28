/**
 * Waits, at the end of each test file, for the responders that `announceMemoryTab` loads on
 * demand (see `memory-tab-presence.ts`).
 *
 * The first write a test makes in memory (an app in storage mode `off` or lean) starts two
 * dynamic imports and does not wait for them. If the file ends first, Vitest tears down the
 * environment while the modules still load, and the run fails with an
 * `EnvironmentTeardownError` blamed on that file ("Cannot load … after the environment was
 * torn down"). Waiting here, after the file's own hooks, lets every load finish in time.
 */
import { afterAll } from "vitest";
import { memoryTabRespondersLoaded } from "@/lib/offline/core/memory-tab-presence";

afterAll(async () => {
  await memoryTabRespondersLoaded();
});
