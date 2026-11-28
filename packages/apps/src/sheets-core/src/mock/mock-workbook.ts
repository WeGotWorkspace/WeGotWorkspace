import * as Y from "yjs";
import { textToDoc } from "@/sheets-core/src/model/file";

const PRODUCTS = [
  "Appels",
  "Boter",
  "Honing",
  "Pasta",
  "Muesli",
  "Koffie",
  "Thee",
  "Brood",
  "Melk",
  "Tomaten",
  "Kaas",
  "Uien",
  "Wortels",
];
const CATEGORIES = ["groente", "zuivel", "voorraad", "bakkerij", "dranken"];

/** Deterministic pseudo-random, so screenshots and play tests see the same numbers. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

/**
 * The mock workbook as YCSV text (spec §3.1 multi-sheet form): "Begroting 2027" with
 * Producten (`rowCount` rows, formulas, a frozen row), Kwartalen (a totals row) and
 * Categorieën. Formulas use the file form: column ref + data row number from 1.
 */
export function mockWorkbookText(rowCount = 3000): string {
  const random = seeded(2027);
  const products: string[] = [];
  for (let row = 1; row <= rowCount; row += 1) {
    const name = PRODUCTS[Math.floor(random() * PRODUCTS.length)];
    const category = CATEGORIES[Math.floor(random() * CATEGORIES.length)];
    const price = (0.5 + random() * 11).toFixed(2);
    const amount = 1 + Math.floor(random() * 40);
    const btw = random() < 0.6 ? "0.09" : "0.21";
    const day = String(1 + (row % 28)).padStart(2, "0");
    const month = String(1 + (row % 12)).padStart(2, "0");
    products.push(
      `${name},${category},${price},${amount},${btw},=prijs${row}*aantal${row}*(1+btw${row}),2027-${month}-${day}`,
    );
  }
  return `---
ycsv_version: 1
name: Begroting 2027
description: Inkoop en marges per kwartaal.
author: Finance team
locale: nl-NL
sheets:
  - ref: producten
    name: Producten
    tab_color: "#16853b"
    frozen_rows: 1
    columns:
      - ref: product
        type: string
      - ref: categorie
        type: string
        validate:
          list: [groente, zuivel, voorraad, bakkerij, dranken]
      - ref: prijs
        type: currency
        currency: EUR
        locale: nl-NL
        validate:
          range:
            min: 0
      - ref: aantal
        type: number
        validate:
          range:
            min: 0
            integer: true
      - ref: btw
        type: percent
      - ref: totaal
        type: currency
        currency: EUR
        locale: nl-NL
        style:
          bold: true
      - ref: besteld
        type: date
        locale: nl-NL
  - ref: kwartalen
    name: Kwartalen
    tab_color: "#0045ff"
    columns:
      - ref: kwartaal
      - ref: omzet
        type: currency
        currency: EUR
        locale: nl-NL
        maximumFractionDigits: 0
      - ref: kosten
        type: currency
        currency: EUR
        locale: nl-NL
        maximumFractionDigits: 0
      - ref: marge
        type: currency
        currency: EUR
        locale: nl-NL
        maximumFractionDigits: 0
      - ref: "Marge %"
        type: percent
        minimumFractionDigits: 1
        maximumFractionDigits: 1
  - ref: categorieën
    name: Categorieën
    tab_color: "#0b3d1b"
    columns:
      - ref: id
      - ref: label
---
product,categorie,prijs,aantal,btw,totaal,besteld
${products.join("\n")}
---
kwartaal,omzet,kosten,marge,Marge %
Q1,48200,31900,=omzet1-kosten1,=marge1/omzet1
Q2,52750,33400,=omzet2-kosten2,=marge2/omzet2
Q3,47100,30250,=omzet3-kosten3,=marge3/omzet3
Q4,61300,38800,=omzet4-kosten4,=marge4/omzet4
Totaal,=SUM(omzet1:omzet4),=SUM(kosten1:kosten4),=omzet5-kosten5,=marge5/omzet5
---
id,label
groente,Groente
zuivel,Zuivel
voorraad,Voorraad
bakkerij,Bakkerij
dranken,Dranken
`;
}

/** A fresh Y.Doc holding the mock workbook (one per story render or test). */
export function createMockWorkbookDoc(rowCount = 3000): Y.Doc {
  const doc = new Y.Doc();
  textToDoc(mockWorkbookText(rowCount), doc);
  return doc;
}

/** A Y.Doc from any YCSV text (the spike stories' seeds). */
export function workbookDocFromText(text: string): Y.Doc {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  return doc;
}
