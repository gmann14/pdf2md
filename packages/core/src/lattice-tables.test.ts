// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

const corpus = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");
const pdf = (name: string) => new Uint8Array(readFileSync(resolve(corpus, name)));
const tableRows = (markdown: string): string[][] =>
  markdown.split("\n")
    .filter((l) => l.startsWith("|") && !/^\|(?:\s*:?-+:?\s*\|)+$/.test(l))
    .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
const para = (y: number): TestPdfLine[] => [
  { text: "This report sets out the figures for the year in plain words for readers.", x: 72, y, size: 10 },
  { text: "Each line of this paragraph is long enough to count as body text here.", x: 72, y: y - 13, size: 10 },
];

describe("ruled tables (TB-10 step B)", () => {
  it("reads the ruled pin tables of the Arduino guide as tables, not headings", async () => {
    const { markdown } = await convert(pdf("manual-arduino-guide.pdf"), { pages: [11] });
    expect(markdown).not.toMatch(/^#+ 1 NC NC/m);
    expect(tableRows(markdown)).toContainEqual(["Pin", "Function", "Type", "Description"]);
    expect(tableRows(markdown)).toContainEqual(["1", "NC", "NC", "Not connected"]);
  });

  it("keeps a wrapped cell in its own cell when the table has drawn rules", async () => {
    const xs = [72, 172, 372, 472];
    const ys = [700, 680, 650, 620, 600];
    const cell = (text: string, col: number, y: number): TestPdfLine => ({ text, x: xs[col] + 4, y, size: 10 });
    const bytes = makePdf({
      pages: [[
        ...para(740),
        cell("Feature", 0, 686), cell("Description", 1, 686), cell("Status", 2, 686),
        cell("Login", 0, 666), cell("Users sign in with an email address", 1, 666),
        cell("and a password.", 1, 654), cell("Done", 2, 666),
        cell("Export", 0, 636), cell("Reports can be saved as a file", 1, 636),
        cell("and sent to other people.", 1, 624), cell("Planned", 2, 636),
        cell("Search", 0, 606), cell("Find any record by name.", 1, 606), cell("Done", 2, 606),
        ...para(570),
      ]],
      rules: [
        ...ys.map((y) => ({ page: 1, x1: 72, y1: y, x2: 472, y2: y })),
        ...xs.map((x) => ({ page: 1, x1: x, y1: 600, x2: x, y2: 700 })),
      ],
    });
    const { markdown } = await convert(bytes);
    expect(tableRows(markdown)).toEqual([
      ["Feature", "Description", "Status"],
      ["Login", "Users sign in with an email address and a password.", "Done"],
      ["Export", "Reports can be saved as a file and sent to other people.", "Planned"],
      ["Search", "Find any record by name.", "Done"],
    ]);
    expect(markdown).toMatch(/for readers\.[\s\S]*\| Feature[\s\S]*\| Search[\s\S]*This report/);
  });

  it("warns and falls back when a page has too many drawn paths", async () => {
    const bytes = makePdf({
      pages: [para(740)],
      rules: Array.from({ length: 5001 }, (_, i) => ({ page: 1, x1: 72, y1: 100 + i * 0.1, x2: 80, y2: 100 + i * 0.1 })),
    });
    const result = await convert(bytes);
    expect(result.messages.map((m) => m.code)).toContain("table_fallback");
    expect(result.markdown).toContain("This report sets out the figures");
  });
});

describe("ruled tables (TB-10 step C)", () => {
  it("reads all three withholding tables on W-4 page 5, one row per income band", async () => {
    const { markdown } = await convert(pdf("government-irs-w4.pdf"), { pages: [5] });
    const separators = markdown.split("\n").filter((l) => /^\|(?:\s*:?-+:?\s*\|)+$/.test(l));
    expect(separators).toHaveLength(3);
    const rows = tableRows(markdown);
    const band = rows.filter((r) => /^\$10,000\s*-\s*19,999$/.test(r[0]));
    expect(band).toHaveLength(3);
    expect(band[0].slice(1, 5)).toEqual(["0", "480", "1,480", "1,850"]);
    expect(rows.some((r) => r[0] === "$0 -")).toBe(false);
  });
});

describe("ruled tables (TB-10 step D)", () => {
  it("D1: does not read the boxes of the W-4 form page as a table", async () => {
    const { markdown } = await convert(pdf("government-irs-w4.pdf"), { pages: [1] });
    expect(tableRows(markdown)).toEqual([]);
  });

  it("D2: does not read the half-ruled tables of the attention paper and the IEEE paper as tables with merged columns", async () => {
    const attention = await convert(pdf("academic-attention-paper.pdf"), { pages: [9] });
    expect(tableRows(attention.markdown).some((r) => r.some((c) => c.includes("train N dmodel")))).toBe(false);
    for (const page of [28, 33]) {
      const ieee = await convert(pdf("multicolumn-ieee-paper.pdf"), { pages: [page] });
      expect(tableRows(ieee.markdown).some((r) => r.some((c) => c.length > 150))).toBe(false);
    }
  });

  it("D3: writes one row per line when ruled rows stack text in every cell", async () => {
    const lexes = await convert(pdf("code-haskell-report.pdf"), { pages: [31] });
    expect(tableRows(lexes.markdown)).toContainEqual(["f.g", "f . g (three tokens)"]);
    const calling = await convert(pdf("code-haskell-report.pdf"), { pages: [114] });
    expect(tableRows(calling.markdown)).toContainEqual(["ccall", "Calling convention of the standard C compiler on a system"]);
  });

  it("D3: keeps a wrapped header in one row", async () => {
    const { markdown } = await convert(pdf("code-book-think-python.pdf"), { pages: [224] });
    expect(tableRows(markdown)[0]).toEqual(["Input size", "Run time of Algorithm A", "Run time of Algorithm B"]);
  });

  it("D4: does not read the boxed title of the census report as a table", async () => {
    const { markdown } = await convert(pdf("tables-census-poverty.pdf"), { pages: [3] });
    expect(tableRows(markdown)).toEqual([]);
  });

  it("reads a ruled table printed sideways on a portrait page", async () => {
    // Reading runs up the page (turn 1): columns grow with PDF y, rows with PDF x.
    const colY = [130, 230, 330, 430];
    const rowX = [100, 130, 160, 190, 220];
    const words = [["Name", "Qty", "Price"], ["Bolt", "10", "0.50"], ["Nut", "20", "0.25"], ["Washer", "30", "0.10"]];
    const lines: TestPdfLine[] = words.flatMap((row, r) =>
      row.map((text, c) => ({ text, x: rowX[r] + 20, y: colY[c] + 6, size: 10, turn: 1 as const })));
    const bytes = makePdf({
      pages: [lines],
      rules: [
        ...rowX.map((x) => ({ page: 1, x1: x, y1: colY[0], x2: x, y2: colY[3] })),
        ...colY.map((y) => ({ page: 1, x1: rowX[0], y1: y, x2: rowX[4], y2: y })),
      ],
    });
    const { markdown } = await convert(bytes);
    expect(tableRows(markdown)).toEqual(words);
  });
});
