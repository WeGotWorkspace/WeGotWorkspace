/** Test support: the shared conformance fixtures (also read by the PHP suite), see packages/apps/docs/local-import.md. */
import { readFileSync } from "node:fs";

const DIR = new URL("../../../../../api/tests/fixtures/contacts-import/", import.meta.url);

export const GOLDEN_FIXTURES = ["edge-cases", "apple-cases", "generated-corpus"] as const;
export type GoldenFixture = (typeof GOLDEN_FIXTURES)[number];

export type Allowlist = {
  serverRejects: Array<{ fixture: string; card: number; uid: string; reason: string }>;
  roundTripLoss: Array<{ fixture: string; uid: string; property: string; reason: string }>;
};

const read = (name: string) => readFileSync(new URL(name, DIR), "utf8");

export const fixtureVcf = (name: GoldenFixture): string => read(`${name}.vcf`);
export const fixtureGolden = (name: GoldenFixture): Array<Record<string, unknown>> =>
  read(`${name}.golden.ndjson`)
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
export const allowlist = (): Allowlist => JSON.parse(read("golden-allowlist.json")) as Allowlist;
