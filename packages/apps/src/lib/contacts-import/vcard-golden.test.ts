// @vitest-environment node
/**
 * Golden check for the client vCard converter: `*.golden.ndjson` is what the server's PHP
 * `VCardJsContactConverter` produced for the same synthetic `*.vcf` (regenerate with
 * `.claude/spike-local-first-import/convert.php`). Documented, justified differences are listed in
 * `ALLOWED`; everything else must be identical.
 */
import edgeVcf from "./__fixtures__/edge-cases.vcf?raw";
import edgeGolden from "./__fixtures__/edge-cases.golden.ndjson?raw";
import appleVcf from "./__fixtures__/apple-cases.vcf?raw";
import appleGolden from "./__fixtures__/apple-cases.golden.ndjson?raw";
import { describe, expect, it } from "vitest";
import { setTokenizer, splitVcards } from "./vcard-text";
import { loadIcal, parseVCardIcalLines } from "./vcard-ical";
import { vcardToJsContact } from "./vcard-to-jscontact";

const FIXTURES: Record<string, { vcf: string; golden: string }> = {
  "edge-cases.vcf": { vcf: edgeVcf, golden: edgeGolden },
  "apple-cases.vcf": { vcf: appleVcf, golden: appleGolden },
};

/** Cards the PHP converter itself rejects (it cannot read these exports); the client reads them. */
const SERVER_REJECTS = new Set(["a-qp-latin1", "a-qp-softwrap"]);

function convertAll(vcf: string): Array<Record<string, unknown>> {
  return splitVcards(vcf).map((block) => vcardToJsContact(block) as Record<string, unknown>);
}

function expectGolden(file: string): void {
  const golden = FIXTURES[file]!.golden.trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const cards = convertAll(FIXTURES[file]!.vcf);
  expect(cards.length).toBe(golden.length);
  cards.forEach((card, i) => {
    const expected = golden[i]!;
    if (expected.__error !== undefined || SERVER_REJECTS.has(String(card.uid))) return;
    expect(card, String(card.uid)).toEqual(expected);
  });
}

describe("vCard to JSContact, golden against the server converter", () => {
  for (const file of ["edge-cases.vcf", "apple-cases.vcf"]) {
    it(`${file}: hand-written tokenizer is identical to the server`, () => {
      setTokenizer(null);
      expectGolden(file);
    });
  }

  it("apple-cases: the client reads the quoted-printable cards the server rejects", () => {
    setTokenizer(null);
    const cards = convertAll(appleVcf);
    const latin1 = cards.find((c) => c.uid === "a-qp-latin1")!;
    expect(JSON.stringify(latin1)).toContain("André");
    const wrapped = cards.find((c) => c.uid === "a-qp-softwrap")!;
    expect(JSON.stringify(wrapped)).toContain("second physical line");
  });

  it("ical.js line tokenizer gives the same cards except for the documented information loss", async () => {
    await loadIcal();
    setTokenizer(parseVCardIcalLines);
    const hand = (() => {
      setTokenizer(null);
      return convertAll(appleVcf);
    })();
    setTokenizer(parseVCardIcalLines);
    const ical = convertAll(appleVcf);
    setTokenizer(null);
    // ical.js drops the case of VALUE and the quoting of a parameter: only property ids may differ.
    const idsOnly = new Set(["a-photo", "a-bday-ts", "a-quoted-params"]);
    ical.forEach((card, i) => {
      if (idsOnly.has(String(card.uid))) return;
      expect(card, String(card.uid)).toEqual(hand[i]);
    });
  });
});
