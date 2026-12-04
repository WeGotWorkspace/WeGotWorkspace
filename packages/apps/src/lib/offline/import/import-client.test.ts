import { describe, expect, it, vi } from "vitest";
import { JmapMethodError, type JmapClient } from "@/lib/jmap-client";
import { createJmapImportClient, ImportClientError } from "@/lib/offline/import/import-client";

function clientWith(call: (name: string, args: Record<string, unknown>) => unknown) {
  const fake = {
    call: vi.fn(async (name: string, args: Record<string, unknown>) => call(name, args)),
  };
  return {
    fake,
    client: createJmapImportClient(async () => ({
      client: fake as unknown as JmapClient,
      accountId: "bob",
    })),
  };
}

const job = {
  id: "ij-1",
  kind: "vcard",
  status: "open",
  itemCount: 10,
  cursor: 4,
  counts: { created: 2, alreadyThere: 1, tooLarge: 1, failed: 0 },
  errors: [{ index: 3, code: "tooLarge", message: "Too big" }],
};

describe("JMAP import client", () => {
  it("creates a job with the target id and reads the item count", async () => {
    const { client, fake } = clientWith(() => ({ created: { job } }));

    await expect(
      client.set({ kind: "vcard", blobId: "jb-1", collectionId: "default", fileName: "a.vcf" }),
    ).resolves.toEqual({ jobId: "ij-1", total: 10 });
    expect(fake.call.mock.calls[0]![1]).toEqual({
      accountId: "bob",
      create: { job: { kind: "vcard", blobId: "jb-1", targetId: "default" } },
    });
  });

  it("maps the step answer: created is imported, status done ends the job", async () => {
    const { client } = clientWith(() => ({ ...job, status: "done", stepped: 6 }));

    await expect(client.step("ij-1")).resolves.toEqual({
      jobId: "ij-1",
      done: true,
      cursor: 4,
      total: 10,
      counts: { imported: 2, alreadyThere: 1, tooLarge: 1, failed: 0 },
      errors: [{ index: 3, message: "Too big" }],
    });
  });

  it.each([
    ["noImportableItems", "no_items"],
    ["tooLarge", "too_large"],
    ["forbidden", "forbidden"],
    ["targetNotFound", "target_missing"],
    ["blobNotFound", "blob_not_found"],
  ])("maps the set error %s", async (type, reason) => {
    const { client } = clientWith(() => ({ notCreated: { job: { type } } }));
    await expect(
      client.set({ kind: "vcard", blobId: "b", collectionId: "default", fileName: "a" }),
    ).rejects.toMatchObject({ reason });
  });

  it.each([
    ["notFound", "job_not_found"],
    ["forbidden", "forbidden"],
    ["targetNotFound", "target_missing"],
    ["blobNotFound", "blob_not_found"],
  ])("maps the step method error %s", async (type, reason) => {
    const { client } = clientWith(() => {
      throw new JmapMethodError("Import/step", "c", { type });
    });
    const error = await client.step("ij-1").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ImportClientError);
    expect(error).toMatchObject({ reason });
  });

  it("returns null for a job the server does not list, and destroys a job on cancel", async () => {
    const { client, fake } = clientWith(() => ({ list: [], notFound: ["ij-1"] }));
    await expect(client.get("ij-1")).resolves.toBeNull();
    await client.destroy("ij-1");
    expect(fake.call.mock.calls.at(-1)![1]).toEqual({ accountId: "bob", destroy: ["ij-1"] });
  });
});
