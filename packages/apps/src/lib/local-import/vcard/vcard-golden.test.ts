// @vitest-environment node
/**
 * THE GOLDEN COMPARE (quality gate, Epic #2388): the client reader against the server converter.
 *
 * `api/tests/fixtures/contacts-import/*.golden.ndjson` is what the PHP `VCardJsContactConverter`
 * produces for the same synthetic `*.vcf` (the PHP suite, `VCardImportGoldenTest`, fails when the
 * server stops matching that file). Here the client reader must produce the SAME JSON for every
 * card. The only allowed differences are the reviewed entries of `golden-allowlist.json`, and an
 * entry whose difference has vanished fails too.
 */
import { describe, expect, it } from "vitest";
import { splitVcardSegments } from "./vcard-text";
import { itemFromSegment } from "./vcard-parse-run";
import { vcardToJsContact } from "./vcard-to-jscontact";
import { allowlist, fixtureGolden, fixtureVcf, GOLDEN_FIXTURES } from "./fixtures";

function cardsOf(vcf: string): Array<Record<string, unknown> | { __error: string }> {
  return splitVcardSegments(vcf)
    .filter((s) => s.kind === "card")
    .map((s) => {
      try {
        return vcardToJsContact(s.text) as Record<string, unknown>;
      } catch (error) {
        return { __error: (error as Error).message };
      }
    });
}

describe("golden compare: client reader vs server converter", () => {
  const allowed = allowlist();

  for (const name of GOLDEN_FIXTURES) {
    it(`${name}: every card is identical to the server's, except the allow-listed ones`, () => {
      const golden = fixtureGolden(name);
      const cards = cardsOf(fixtureVcf(name));
      expect(cards.length, "card count").toBe(golden.length);
      const rejects = allowed.serverRejects.filter((e) => e.fixture === name);
      const stale: string[] = [];
      const differences: string[] = [];
      cards.forEach((card, i) => {
        const server = golden[i]!;
        const entry = rejects.find((e) => e.card === i);
        if (server.__error !== undefined) {
          if (!entry)
            differences.push(
              `card ${i}: server rejects it (${String(server.__error)}) and no allow-list entry`,
            );
          else if ("__error" in card)
            differences.push(`card ${i}: allow-listed as readable by the client, but it fails too`);
          else if (card.uid !== entry.uid)
            differences.push(`card ${i}: allow-list uid ${entry.uid} != ${String(card.uid)}`);
          return;
        }
        if (entry)
          stale.push(`card ${i} (${entry.uid}) is allow-listed but the server reads it now`);
        // Same JSON, byte for byte (key order included: the property id hashes depend on it).
        if (JSON.stringify(card) !== JSON.stringify(server)) {
          differences.push(`card ${i} (${String(server.uid)}): differs from the server`);
          expect(card, `card ${i} (${String(server.uid)})`).toEqual(server);
        }
      });
      expect(stale, "stale allow-list entries").toEqual([]);
      expect(differences, "differences").toEqual([]);
    });
  }

  it("the Latin-1 and soft-wrapped quoted-printable cards are read with the right text", () => {
    const cards = cardsOf(fixtureVcf("apple-cases")) as Array<Record<string, unknown>>;
    expect(JSON.stringify(cards[3])).toContain("André");
    expect(JSON.stringify(cards[4])).toContain("second physical line");
  });

  it("the fixtures cover the Apple-style 3.0 shapes", () => {
    const vcf = fixtureVcf("apple-cases");
    for (const shape of [
      /^item\d+\.X-ABLabel:/im,
      /_\$!<Home>!\$_/,
      /ENCODING=QUOTED-PRINTABLE/i,
      /CHARSET=/i,
      /^PHOTO;.*ENCODING=b/im,
      /^TEL;(CELL|cell|HOME);?[^=]*:/m,
      /\\n/,
    ]) {
      expect(vcf, String(shape)).toMatch(shape);
    }
    for (const segment of splitVcardSegments(vcf))
      expect(itemFromSegment(segment).card).not.toBeNull();
  });
});
