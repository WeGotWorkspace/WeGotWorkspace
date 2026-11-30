import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../engine/engine";
import { textToDoc } from "../model/file";
import { Workbook } from "../model/view";
import { parseFormula } from "./parser";

/**
 * The functions of ycsv-spec §8.1 that formulajs lacks or gets wrong, as the "Q1 overzicht"
 * sheet of the studio test file uses them.
 */
const FILE = `---
sheets:
  - ref: producten
    header: true
    columns:
      - ref: Product
      - ref: Categorie
      - ref: Totaal
      - ref: Datum
        type: date
      - ref: Actief
        type: boolean
  - ref: categorieen
    header: true
    columns:
      - ref: Id
      - ref: Label
      - ref: Korting
  - ref: q1
    header: false
    columns:
      - ref: A
      - ref: B
---
Product,Categorie,Totaal,Datum,Actief
Peren,fruit,7.2,2026-03-31,=TRUE()
Melk,zuivel,3.57,2026-02-01,=FALSE()
Appels,fruit,2.7,2026-01-05,=TRUE()
Kiwi,fruit,1,2026-01-07,=FALSE()
---
Id,Label,Korting
fruit,Fruit,0.1
bakkerij,Bakkerij,0
zuivel,Zuivel,0.05
---
x,=0
`;

/** The value of `formula` evaluated in the q1 sheet. */
function value(formula: string) {
  const doc = new Y.Doc();
  textToDoc(FILE.replace("x,=0", `x,"${formula.replaceAll('"', '""')}"`), doc);
  const book = new Workbook(doc);
  const engine = new WorkbookEngine(doc);
  const id = book.sheetIdByRef("q1") as string;
  const view = book.view(id)!;
  return engine.value(id, "B", view.rowIds[0]!);
}

describe("postfix percent (§8.6)", () => {
  it("reads 50% as 0.5 and keeps % out of the operators", () => {
    expect(value("=50%*4")).toBe(2);
    expect(value("=7%")).toBe(0.07);
    expect(value("=2+10%")).toBe(2.1);
    expect(parseFormula("50%")).toEqual({
      k: "bin",
      op: "/",
      l: { k: "num", v: 50 },
      r: { k: "num", v: 100 },
    });
  });

  it("no longer reads % as modulo: that is MOD()", () => {
    expect(value("=MOD(7,3)")).toBe(1);
    expect(value("=7%3")).toBe("#SYNTAX");
  });
});

describe("table functions get rows", () => {
  it("VLOOKUP over a range of several columns", () => {
    expect(value('=VLOOKUP("fruit",categorieen!Id:categorieen!Korting,3,FALSE())')).toBe(0.1);
    expect(value('=VLOOKUP("zuivel",categorieen!Id:categorieen!Label,2,FALSE())')).toBe("Zuivel");
  });

  it("one column stays a list (SUM, INDEX/MATCH)", () => {
    expect(value("=SUM(producten!Totaal)")).toBeCloseTo(14.47);
    expect(value('=INDEX(categorieen!Label,MATCH("zuivel",categorieen!Id,0))')).toBe("Zuivel");
  });
});

describe("XLOOKUP and XMATCH", () => {
  it("finds a value, case-insensitive", () => {
    expect(value('=XLOOKUP("zuivel",categorieen!Id,categorieen!Korting,"?")')).toBe(0.05);
    expect(value('=XLOOKUP("ZUIVEL",categorieen!Id,categorieen!Label)')).toBe("Zuivel");
    expect(value('=XMATCH("bakkerij",categorieen!Id)')).toBe(2);
  });

  it("falls back to if_not_found, else an error", () => {
    expect(value('=XLOOKUP("vis",categorieen!Id,categorieen!Korting,"?")')).toBe("?");
    expect(value('=XLOOKUP("vis",categorieen!Id,categorieen!Korting)')).toBe("#N/A");
  });

  it("searches from the end and takes the next smaller or larger", () => {
    expect(value('=XLOOKUP("fruit",producten!Categorie,producten!Product,"",0,-1)')).toBe("Kiwi");
    expect(value('=XLOOKUP(3,producten!Totaal,producten!Product,"?",-1)')).toBe("Appels");
    expect(value('=XLOOKUP(3,producten!Totaal,producten!Product,"?",1)')).toBe("Melk");
  });
});

describe("criteria match TRUE and FALSE", () => {
  it("SUMIFS and COUNTIF on a boolean column", () => {
    expect(
      value('=SUMIFS(producten!Totaal,producten!Categorie,"fruit",producten!Actief,TRUE())'),
    ).toBeCloseTo(9.9);
    expect(value("=COUNTIF(producten!Actief,FALSE())")).toBe(2);
  });
});

describe("TEXT with a date or time format", () => {
  it("formats a date cell, a serial and a time", () => {
    expect(value('=TEXT(producten!Datum3,"dd-mm-yyyy")')).toBe("05-01-2026");
    expect(value('=TEXT(producten!Datum3,"d/m/yy")')).toBe("5/1/26");
    expect(value('=TEXT(46027,"yyyy-mm-dd")')).toBe("2026-01-05");
    expect(value('=TEXT("09:05:00","hh:mm")')).toBe("09:05");
    expect(value('=TEXT("2026-01-05T14:30:00","h:mm AM/PM")')).toBe("2:30 PM");
  });

  it("leaves number formats to formulajs", () => {
    expect(value('=TEXT(0.5,"0%")')).toBe("50%");
  });
});

describe("dates from functions stay on their day", () => {
  it("DATE, EOMONTH and EDATE give the local day, not the UTC one", () => {
    expect(value("=DATE(2026,1,5)")).toBe("2026-01-05");
    expect(value("=EOMONTH(producten!Datum3,0)")).toBe("2026-01-31");
    expect(value("=EDATE(producten!Datum3,1)")).toBe("2026-02-05");
  });
});

describe("dates are serial numbers inside a formula (§7.6)", () => {
  it("date cells subtract, compare and feed MIN and MAX", () => {
    expect(value("=MAX(producten!Datum)-MIN(producten!Datum)")).toBe(85);
    expect(value("=producten!Datum1>producten!Datum2")).toBe(true);
    expect(value("=producten!Datum3=DATE(2026,1,5)")).toBe(true);
    expect(value("=YEAR(producten!Datum1)")).toBe(2026);
  });

  it("a date result stays a date: functions, MIN/MAX, a date plus days", () => {
    expect(value("=MIN(producten!Datum)")).toBe("2026-01-05");
    expect(value("=producten!Datum3+7")).toBe("2026-01-12");
    expect(value("=EOMONTH(producten!Datum3,0)+1")).toBe("2026-02-01");
    expect(value("=IF(TRUE(),producten!Datum2,0)")).toBe("2026-02-01");
  });

  it("days and counts stay numbers", () => {
    expect(value("=DAYS(producten!Datum1,producten!Datum3)")).toBe(85);
    expect(value("=NETWORKDAYS(producten!Datum3,producten!Datum1)")).toBe(62);
    expect(value("=COUNT(producten!Datum)")).toBe(4);
  });

  it("times are fractions of a day", () => {
    expect(value("=TIME(9,30,0)*24")).toBe(9.5);
  });
});

describe("HYPERLINK (§8.10)", () => {
  it("shows the label, else the address", () => {
    expect(value('=HYPERLINK("https://example.org/","Voorbeeld")')).toBe("Voorbeeld");
    expect(value('=HYPERLINK("https://example.org/")')).toBe("https://example.org/");
  });
});

describe("the open points of the Q1 sheet", () => {
  it("left-out arguments take the default", () => {
    expect(value("=XLOOKUP(3,producten!Totaal,producten!Product,,-1)")).toBe("Appels");
    expect(value('=XLOOKUP("vis",producten!Product,producten!Totaal,,0)')).toBe("#N/A");
    expect(value("=IF(FALSE(),1,)")).toBe(0);
    expect(value("=ROUND(1.26,)")).toBe(1);
  });

  it("#N/A is an error of its own: NA(), a literal, a lookup that finds nothing", () => {
    expect(value("=NA()")).toBe("#N/A");
    expect(value("=#N/A")).toBe("#N/A");
    expect(value('=VLOOKUP("vis",categorieen!Id:categorieen!Korting,3,FALSE())')).toBe("#N/A");
    expect(value('=MATCH("vis",categorieen!Id,0)')).toBe("#N/A");
    expect(value("=SQRT(-1)")).toBe("#NUM");
  });

  it("IFERROR, IFNA and the IS checks see errors", () => {
    expect(value('=IFERROR(1/0,"n.v.t.")')).toBe("n.v.t.");
    expect(value('=IFNA(NA(),"geen")')).toBe("geen");
    expect(value('=IFNA(1/0,"geen")')).toBe("#DIV/0");
    expect(value("=ISNA(NA())")).toBe(true);
    expect(value("=ISERR(NA())")).toBe(false);
    expect(value("=ISERROR(1/0)")).toBe(true);
    expect(value("=IFERROR(5,0)")).toBe(5);
  });

  it("precedence as the spec: a sign before ^, ^ from the left", () => {
    expect(value("=-2^2")).toBe(4);
    expect(value("=2^3^2")).toBe(64);
    expect(value("=0-2^2")).toBe(-4);
    expect(value("=2^-1")).toBe(0.5);
    expect(value("=+5")).toBe(5);
    expect(value("=-50%")).toBe(-0.5);
  });

  it("text compares case-insensitive, types stay apart", () => {
    expect(value('="a"="A"')).toBe(true);
    expect(value('="é"="e"')).toBe(false);
    expect(value('="Appel"<>"appel"')).toBe(false);
    expect(value('=TRUE()="TRUE"')).toBe(false);
    expect(value('=producten!Product1="PEREN"')).toBe(true);
  });
});

describe("runaway formulas", () => {
  it("refuses a function that allocates by its argument", () => {
    expect(value("=MUNIT(40000)")).toBe("#NAME");
    expect(value('=REPT("x",500000000)')).toBe("#VALUE");
    expect(value("=WORKDAY(1,1000000000000)")).toBe("#VALUE");
  });

  it("keeps REPT and the common functions", () => {
    expect(value('=REPT("ab",3)')).toBe("ababab");
    expect(value("=SUM(1,2)")).toBe(3);
  });
});
