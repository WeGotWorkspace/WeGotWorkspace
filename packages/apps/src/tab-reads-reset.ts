/**
 * Forgets the per-tab shared reads (`tab-shared-read.ts`, the JMAP session and
 * read cache) before each test. A real tab keeps an answer for a few seconds to
 * join the reads of one view open; across tests that would hand one test the
 * answer another test's mocks gave.
 */
import { beforeEach } from "vitest";
import { resetTabReadsForTests } from "@/lib/api/wgw/tab-shared-read";

beforeEach(() => {
  resetTabReadsForTests();
});
