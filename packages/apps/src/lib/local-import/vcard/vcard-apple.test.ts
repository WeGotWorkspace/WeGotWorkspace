// @vitest-environment node
/** Apple-style vCard 3.0 cases, asserted on the outcome (the golden compare covers equality with the server). */
import { describe, expect, it } from "vitest";
import { vcardToJsContact } from "./vcard-to-jscontact";

const vcard = (...lines: string[]) =>
  ["BEGIN:VCARD", "VERSION:3.0", "UID:apple", "FN:A", ...lines, "END:VCARD"].join("\n");
const convert = (...lines: string[]) => vcardToJsContact(vcard(...lines)) as Obj;
const first = (o: Obj | undefined) => Object.values(o ?? {})[0] as Obj;

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Apple vCard 3.0", () => {
  it("groups: itemN.X-ABLabel labels the property of the same group; a label that repeats the type is dropped", () => {
    const home = convert(
      "item1.EMAIL;type=INTERNET;type=HOME:a@example.test",
      "item1.X-ABLabel:_$!<Home>!$_",
    );
    expect(first(home.emails)).toMatchObject({
      address: "a@example.test",
      contexts: { private: true },
    });
    expect(first(home.emails).label).toBeUndefined();
    const other = convert(
      "item1.EMAIL;type=INTERNET:a@example.test",
      "item1.X-ABLabel:_$!<Other>!$_",
    );
    expect(first(other.emails).label).toBe("_$!<Other>!$_");
  });

  it("a custom label is kept as the label", () => {
    const card = convert("item2.TEL:+31 6 1", "item2.X-ABLabel:Grandma");
    expect(first(card.phones).label).toBe("Grandma");
  });

  it("quoted-printable UTF-8 and Latin-1, with CHARSET and soft line breaks", () => {
    const utf8 = convert("NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:caf=C3=A9");
    expect(first(utf8.notes).note).toBe("café");
    const latin1 = convert("NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=ISO-8859-1:Andr=E9");
    expect(first(latin1.notes).note).toBe("André");
    const soft = convert("NOTE;ENCODING=QUOTED-PRINTABLE:first =", " second");
    expect(first(soft.notes).note).toBe("first second");
  });

  it("folded lines are joined, mid-word and at a space", () => {
    const card = convert("NOTE:This is a long", " er note that is fol", "  ded here");
    expect(first(card.notes).note).toBe("This is a longer note that is fol ded here");
  });

  it("escapes: comma, semicolon, backslash and newline in text and compound values", () => {
    const card = convert("NOTE:a\\, b\\; c \\\\ d\\ne", "ORG:Acme\\;Inc;Dept\\, A");
    expect(first(card.notes).note).toBe("a, b; c \\ d\ne");
    expect(first(card.organizations).name).toBe("Acme;Inc");
  });

  it("embedded base64 PHOTO becomes a data URI; a bare TYPE parameter is a type", () => {
    const card = convert(
      "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ",
      "TEL;CELL:+31 6 2",
      "TEL;HOME;FAX:+31 20 1",
    );
    expect(first(card.media).uri).toBe("data:image/jpeg;base64,/9j/4AAQ");
    const phones = Object.values(card.phones) as Array<Obj>;
    expect(phones[0]!.features).toMatchObject({ mobile: true });
    expect(phones[1]!.features).toMatchObject({ fax: true });
    expect(phones[1]!.contexts).toMatchObject({ private: true });
  });

  it("lower-case property names and parameters are read", () => {
    const card = convert("tel;type=work:+31 6 3", "email;type=internet,pref:b@example.test");
    expect(first(card.phones).contexts).toMatchObject({ work: true });
    expect(first(card.emails).pref).toBe(1);
  });

  it("unknown X- properties are kept verbatim, not dropped", () => {
    const card = convert("X-ABUID:ABC:ABPerson", "X-SOMETHING;X-FLAG=1:a\\;b");
    const names = (card.vCardProps as unknown[][]).map((t) => t[0]);
    expect(names).toEqual(expect.arrayContaining(["X-ABUID", "X-SOMETHING"]));
  });
});
