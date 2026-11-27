import { emptyColumn } from "./memory-workbook-source";
import type { ColumnType, Sheet, SheetColumn, Workbook } from "./workbook-types";

const PRODUCTS = [
  "Appels",
  "Brood",
  "Kaas",
  "Melk",
  "Koffie",
  "Thee",
  "Rijst",
  "Pasta",
  "Tomaten",
  "Uien",
  "Olijfolie",
  "Yoghurt",
  "Boter",
  "Eieren",
  "Honing",
  "Muesli",
  "Wortels",
  "Spinazie",
];
const CATEGORIES = ["groente", "zuivel", "bakkerij", "dranken", "voorraad"];

/** Deterministic pseudo-random numbers, so stories and screenshots stay stable. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function column(name: string, type: ColumnType, extra: Partial<SheetColumn> = {}): SheetColumn {
  return { ...emptyColumn(name), type, ...extra };
}

function productsSheet(rowCount: number): Sheet {
  const random = seeded(2027);
  const columns = [
    column("product", "string", { width: 160, validate: { required: true } }),
    column("categorie", "string", { validate: { list: CATEGORIES } }),
    column("prijs", "currency", {
      format: { currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 },
      validate: { min: 0 },
    }),
    column("aantal", "number", {
      format: { maximumFractionDigits: 0 },
      validate: { min: 0, integer: true },
      width: 96,
    }),
    column("btw", "percent", { width: 80 }),
    column("totaal", "currency", {
      format: { currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 },
      style: { bold: true },
    }),
    column("besteld", "date", { format: { dateStyle: "medium" }, width: 128 }),
  ];
  const rows = Array.from({ length: rowCount }, (_, index) => {
    const row = index + 1;
    const product = PRODUCTS[Math.floor(random() * PRODUCTS.length)]!;
    const category = CATEGORIES[Math.floor(random() * CATEGORIES.length)]!;
    const price = (0.25 + random() * 12).toFixed(2);
    const amount = String(1 + Math.floor(random() * 40));
    const vat = random() < 0.8 ? "0.09" : "0.21";
    const day = 1 + Math.floor(random() * 28);
    const month = 1 + Math.floor(random() * 12);
    const date = `2027-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return [product, category, price, amount, vat, `=prijs${row}*aantal${row}*(1+btw${row})`, date];
  });
  return {
    id: "s-producten",
    ref: "producten",
    name: "Producten",
    header: true,
    tabColor: "#16853b",
    frozenRows: 1,
    columns,
    rows,
    cellStyles: {},
  };
}

function quartersSheet(): Sheet {
  const columns = [
    column("kwartaal", "string", { width: 120 }),
    column("omzet", "currency", { format: { currency: "EUR", maximumFractionDigits: 0 } }),
    column("kosten", "currency", { format: { currency: "EUR", maximumFractionDigits: 0 } }),
    column("marge", "currency", { format: { currency: "EUR", maximumFractionDigits: 0 } }),
    column("Marge %", "percent", { format: { maximumFractionDigits: 1 } }),
  ];
  const data: [string, number, number][] = [
    ["Q1", 48200, 31900],
    ["Q2", 52750, 33400],
    ["Q3", 47100, 30250],
    ["Q4", 61300, 38800],
  ];
  const rows = data.map(([quarter, revenue, cost], index) => {
    const row = index + 1;
    return [
      quarter,
      String(revenue),
      String(cost),
      `=omzet${row}-kosten${row}`,
      `=marge${row}/omzet${row}`,
    ];
  });
  rows.push([
    "Totaal",
    "=SUM(omzet1:omzet4)",
    "=SUM(kosten1:kosten4)",
    "=omzet5-kosten5",
    "=marge5/omzet5",
  ]);
  return {
    id: "s-kwartalen",
    ref: "kwartalen",
    name: "Kwartalen",
    header: true,
    tabColor: "#0045ff",
    frozenRows: 1,
    columns,
    rows,
    cellStyles: { [`5:${columns[0]!.id}`]: { bold: true } },
  };
}

function categoriesSheet(): Sheet {
  const columns = [column("id", "string"), column("label", "string", { width: 160 })];
  return {
    id: "s-categorieen",
    ref: "categorieën",
    name: "Categorieën",
    header: true,
    frozenRows: 1,
    columns,
    rows: CATEGORIES.map((id) => [id, id.charAt(0).toUpperCase() + id.slice(1)]),
    cellStyles: {},
  };
}

/** The mock workbook for Storybook and the dev app: three sheets, one with `rowCount` rows. */
export function createMockWorkbook(rowCount = 3000): Workbook {
  return {
    meta: {
      title: "Begroting 2027",
      description: "Inkoop en marges per kwartaal.",
      author: "Finance team",
      created: "2026-11-27",
    },
    sheets: [productsSheet(rowCount), quartersSheet(), categoriesSheet()],
  };
}
