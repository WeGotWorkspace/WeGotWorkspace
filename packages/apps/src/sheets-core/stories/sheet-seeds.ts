/** Seeds from the spike stories (spike 6 cell UX, spike 8 a11y, integration workbook). */
export const UX_SEED = `---
ycsv_version: 1
name: Q3 Omzet
columns:
  - ref: product
    name: Product
    type: string
  - ref: aantal
    name: Aantal
    type: number
  - ref: prijs
    name: Prijs
    type: currency
    currency: EUR
    locale: nl-NL
  - ref: totaal
    name: Totaal
    type: currency
    currency: EUR
    locale: nl-NL
  - ref: datum
    name: Datum
    type: string
  - ref: notitie
    name: Notitie
    type: string
defs:
  btw: 0.21
---
product,aantal,prijs,totaal,datum,notitie
Appels,6,0.45,=aantal*prijs*(1+btw),2026-01-01,Item 1
Brood,2,2.99,=aantal*prijs*(1+btw),2026-01-02,
Kaas,1,4.50,=aantal*prijs*(1+btw),,
Wijn,3,8.95,=aantal*prijs*(1+btw),,
Totaal,=SUM(aantal1:aantal4),,=SUM(totaal1:totaal4),,
Fout,=aantal99,,=totaal6,,
`;

export function bigSeed(rows: number): string {
  const lines: string[] = [];
  for (let i = 1; i <= rows; i += 1) lines.push(`${i},Item ${i},${(i * 7) % 1000},=bedrag*2`);
  return `---
ycsv_version: 1
name: Big
columns:
  - ref: id
    type: number
  - ref: naam
  - ref: bedrag
    type: number
  - ref: dubbel
    type: number
---
id,naam,bedrag,dubbel
${lines.join("\n")}
`;
}

export function wideSeed(rows: number, cols: number): string {
  const refs = Array.from({ length: cols }, (_, c) => `k${c + 1}`);
  const lines: string[] = [];
  for (let i = 1; i <= rows; i += 1)
    lines.push(refs.map((_, c) => (c === 2 ? "=k1+k2" : String(i * (c + 1)))).join(","));
  return `---
ycsv_version: 1
name: Wide
columns:
${refs.map((ref, c) => `  - ref: ${ref}\n    name: Kolom ${c + 1}\n    type: number`).join("\n")}
---
${refs.join(",")}
${lines.join("\n")}
`;
}

export const EMPTY_SEED = `---
ycsv_version: 1
name: Leeg
columns:
  - ref: a
  - ref: b
  - ref: c
  - ref: d
---
a,b,c,d
${Array.from({ length: 20 }, () => ",,,").join("\n")}
`;

export const MULTI_SEED = `---
ycsv_version: 1
defs:
  btw: 0.21
sheets:
  - ref: producten
    name: Producten
    columns:
      - ref: product
        type: string
      - ref: categorie
        type: string
      - ref: prijs
        type: number
      - ref: incl
        type: number
      - ref: label
        type: string
  - ref: categorieën
    name: Categorieën
    columns:
      - ref: id
        type: string
      - ref: label
        type: string
      - ref: aantal
        type: number
---
product,categorie,prijs,incl,label
Appels,fruit,0.45,=prijs1*(1+btw),=categorieën!label1
Brood,bakkerij,2.99,=prijs2*(1+btw),=categorieën!label2
Melk,zuivel,1.19,=prijs3*(1+btw),=SUM(categorieën!aantal1:categorieën!aantal3)
---
id,label,aantal
fruit,Fruit,1
bakkerij,Bakkerij,2
zuivel,Zuivel,3
`;
