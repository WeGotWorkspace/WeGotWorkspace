// @vitest-environment node
import { describe, expect, it } from "vitest";
import { vcardSeededUid } from "./vcard-uid-seed";
import { vcardToJsContact } from "./vcard-to-jscontact";

const PLAIN = "BEGIN:VCARD\nVERSION:3.0\nFN:No UID Contact\nEND:VCARD";

describe("UID seed for a card without UID", () => {
  it("matches the fixed vector of the spec", () => {
    expect(vcardSeededUid(PLAIN)).toBe("urn:uuid:56512f26-d7f8-2042-4def-a385d5b6d56a");
  });

  it("ignores PRODID, REV (any case, with parameters), CRLF, CR, a BOM, blank lines and trailing blanks", () => {
    const noisy =
      "﻿BEGIN:VCARD\r\nVERSION:3.0\r\nPRODID:-//Other Tool//EN\r\nrev;X=1:2030-01-01\r\n\r\nFN:No UID Contact   \r\nREV:2024-01-15T09:30:00Z\r\nEND:VCARD\r\n";
    expect(vcardSeededUid(noisy)).toBe(vcardSeededUid(PLAIN));
    expect(vcardSeededUid(PLAIN.replace(/\n/g, "\r"))).toBe(vcardSeededUid(PLAIN));
  });

  it("joins folded lines before hashing, so a folded card equals its unfolded form", () => {
    const folded = "BEGIN:VCARD\nVERSION:3.0\nFN:No UID\n  Contact\nEND:VCARD";
    const unfolded = "BEGIN:VCARD\nVERSION:3.0\nFN:No UID Contact\nEND:VCARD";
    expect(vcardSeededUid(folded)).toBe(vcardSeededUid(unfolded));
    expect(vcardSeededUid(folded.replace("\n  C", "\n\tC"))).toBe(
      vcardSeededUid("BEGIN:VCARD\nVERSION:3.0\nFN:No UIDContact\nEND:VCARD"),
    );
  });

  it("trims only what PHP rtrim trims: a trailing NBSP is data, a trailing tab or NUL is not", () => {
    const withText = (tail: string) =>
      `BEGIN:VCARD\nVERSION:3.0\nFN:No UID Contact${tail}\nEND:VCARD`;
    expect(vcardSeededUid(withText("\u00a0"))).not.toBe(vcardSeededUid(PLAIN));
    expect(vcardSeededUid(withText("\u2028"))).not.toBe(vcardSeededUid(PLAIN));
    expect(vcardSeededUid(withText("\t \0\x0B"))).toBe(vcardSeededUid(PLAIN));
  });

  it("a line of only NBSP is kept, a line of only space, tab and VT is dropped", () => {
    const base = "BEGIN:VCARD\nVERSION:3.0\n%\nFN:No UID Contact\nEND:VCARD";
    expect(vcardSeededUid(base.replace("%\n", " \t\x0B\n"))).toBe(vcardSeededUid(PLAIN));
    expect(vcardSeededUid(base.replace("%\n", "\u00a0\n"))).not.toBe(vcardSeededUid(PLAIN));
  });

  it("any other change is another contact", () => {
    expect(vcardSeededUid(PLAIN.replace("No UID", "Some UID"))).not.toBe(vcardSeededUid(PLAIN));
  });

  it("is what the converter uses, and a card with a UID keeps it", () => {
    expect(vcardToJsContact(PLAIN).uid).toBe("urn:uuid:56512f26-d7f8-2042-4def-a385d5b6d56a");
    expect(vcardToJsContact(PLAIN.replace("FN:", "UID:keep-me\nFN:")).uid).toBe("keep-me");
  });
});
