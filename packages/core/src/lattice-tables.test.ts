// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, makeRawPdf, type TestPdfLine } from "./testing/make-pdf.js";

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

describe("ruled tables: marks and turned text in cells", () => {
  const xs = [72, 172, 272, 372];
  const ys = [700, 680, 660, 640, 620];
  const rules = [
    ...ys.map((y) => ({ page: 1, x1: xs[0], y1: y, x2: xs[3], y2: y })),
    ...xs.map((x) => ({ page: 1, x1: x, y1: ys[4], x2: x, y2: ys[0] })),
  ];
  const cell = (text: string, col: number, row: number): TestPdfLine => ({ text, x: xs[col] + 4, y: ys[row] - 14, size: 10 });
  /** A footnote mark: small, raised, right after a cell's text. */
  const mark = (text: string, after: TestPdfLine): TestPdfLine =>
    ({ text, x: after.x + after.text.length * 5.6, y: after.y + 4.5, size: 6 });

  it("keeps a raised footnote mark after its word, and in the same row", async () => {
    const item = cell("Item", 0, 0);
    const bolts = cell("480", 1, 1);
    const bytes = makePdf({
      pages: [[
        ...para(740),
        item, mark("a", item), cell("Count", 1, 0), cell("Price", 2, 0),
        cell("Bolts", 0, 1), bolts, mark("1", bolts), cell("0.50", 2, 1),
        cell("Nuts", 0, 2), cell("200", 1, 2), cell("0.25", 2, 2),
        cell("Washers", 0, 3), cell("300", 1, 3), cell("0.10", 2, 3),
        ...para(590),
      ]],
      rules,
    });
    const rows = tableRows((await convert(bytes)).markdown);
    // Four ruled rows: the mark above "480" is not a row of its own.
    expect(rows).toHaveLength(4);
    expect(rows[0][0]).toMatch(/^Item ?a$/);
    expect(rows[1]).toEqual(["Bolts", expect.stringMatching(/^480 ?1$/), "0.50"]);
  });

  it("puts a column heading that reads up the page in its own column", async () => {
    const colX = [72, 200, 230, 260, 290, 320];
    const rowY = [700, 630, 612, 594, 576];
    const heads = ["Throughput", "Latency", "Accuracy", "Cost"];
    const names = ["Alpha", "Beta", "Gamma"];
    const lines: TestPdfLine[] = [
      { text: "Product", x: 76, y: 636, size: 10 },
      // Turned a quarter turn: the glyphs lie to the left of x and run up from y.
      ...heads.map((text, i): TestPdfLine => ({ text, x: colX[i + 1] + 19, y: 634, size: 10, turn: 1 })),
      ...names.flatMap((name, r): TestPdfLine[] => [
        { text: name, x: 76, y: rowY[r + 1] - 13, size: 10 },
        ...heads.map((_, c): TestPdfLine => ({ text: String((r + 1) * 10 + c), x: colX[c + 1] + 6, y: rowY[r + 1] - 13, size: 10 })),
      ]),
    ];
    const bytes = makePdf({
      pages: [[...para(740), ...lines, ...para(540)]],
      rules: [
        ...rowY.map((y) => ({ page: 1, x1: colX[0], y1: y, x2: colX[5], y2: y })),
        ...colX.map((x) => ({ page: 1, x1: x, y1: rowY[4], x2: x, y2: rowY[0] })),
      ],
    });
    const rows = tableRows((await convert(bytes)).markdown);
    expect(rows[0]).toEqual(["Product", ...heads]);
    expect(rows[1]).toEqual(["Alpha", "10", "11", "12", "13"]);
  });
});

describe("ruled tables: rules drawn by an annotation", () => {
  it("reads the rules at the annotation's place on the page", async () => {
    const stream = (dict: string, body: string) => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
    const xs = [72, 172, 372, 472];
    const ys = [700, 680, 650, 630];
    const at = (w: string, c: number, y: number) => `BT /F1 10 Tf 1 0 0 1 ${xs[c] + 4} ${y} Tm (${w}) Tj ET`;
    // The wrapped cell is what the rules are needed for: without them the
    // second line of the cell is read as a row of its own.
    const text = [
      at("Feature", 0, 686), at("Description", 1, 686), at("Status", 2, 686),
      at("Login", 0, 666), at("Users sign in with an email address", 1, 666), at("and a password.", 1, 654), at("Done", 2, 666),
      at("Search", 0, 636), at("Find any record by name.", 1, 636), at("Done", 2, 636),
    ].join("\n");
    // The annotation draws the grid in its own space (0..400 by 0..70); its
    // /Rect puts that drawing at 72..472 by 630..700 on the page.
    const grid = [
      ...ys.map((y) => `0 ${y - 630} m 400 ${y - 630} l S`),
      ...xs.map((x) => `${x - 72} 0 m ${x - 72} 70 l S`),
    ].join("\n");
    const bytes = makeRawPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /Annots [6 0 R] >>",
      stream("", text),
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Annot /Subtype /Stamp /Rect [72 630 472 700] /F 4 /AP << /N 7 0 R >> >>",
      stream("/Type /XObject /Subtype /Form /BBox [0 0 400 70]", grid),
    ]);
    const { markdown } = await convert(bytes);
    expect(tableRows(markdown)).toEqual([
      ["Feature", "Description", "Status"],
      ["Login", "Users sign in with an email address and a password.", "Done"],
      ["Search", "Find any record by name.", "Done"],
    ]);
  });
});

describe("ruled tables: glyphs with no Unicode mapping in cells", () => {
  it("reads glyph names, puts back hidden digits and marks lost glyphs inside ruled cells", async () => {
    // Font F1 is Type 3 with no /ToUnicode map: only glyph names say what a code is.
    // "one.tab" (25) and "eight.tab" (7) are read from their names. "three.tab" sits at
    // code 13, which PDF.js reads as white space, so it comes back from the drawing
    // operations. "g1" and "g2" say nothing and are shown as U+FFFD.
    // The wrapped cells are what the rules are needed for: without them the
    // second line of a cell is read as a row of its own.
    // The font gives its letters no width, so each Type 3 string starts with a digit.
    const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
    const xs = [72, 172, 372, 472];
    const ys = [700, 680, 650, 620];
    const rules = [
      ...ys.map((y) => `q 0.5 w ${xs[0]} ${y} m ${xs[3]} ${y} l S Q`),
      ...xs.map((x) => `q 0.5 w ${x} ${ys[3]} m ${x} ${ys[0]} l S Q`),
    ];
    const text = (font: 1 | 2, x: number, y: number, s: string) => `BT /F${font} 10 Tf 1 0 0 1 ${x} ${y} Tm (${s}) Tj ET`;
    const cell = (font: 1 | 2, col: number, y: number, s: string) => text(font, xs[col] + 4, y, s);
    const paragraph = (y: number) => [
      text(2, 72, y, "This report sets out the figures for the year in plain words for readers."),
      text(2, 72, y - 13, "Each line of this paragraph is long enough to count as body text here."),
    ];
    const bytes = makeRawPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 7 0 R >> >> /Contents 5 0 R >>",
      "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 6 0 R /g2 6 0 R /eight.tab 6 0 R /three.tab 6 0 R /one.tab 6 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2 7 /eight.tab 13 /three.tab 25 /one.tab] >> /FirstChar 1 /LastChar 25 /Widths [600 600 0 0 0 0 600 0 0 0 0 0 600 0 0 0 0 0 0 0 0 0 0 0 600] >>",
      stream([
        ...rules,
        ...paragraph(740),
        cell(2, 0, 686, "Group"), cell(2, 1, 686, "Description"), cell(2, 2, 686, "Code"),
        cell(2, 0, 666, "Children"), cell(1, 1, 666, "\\031\\007 years or under"),
        cell(2, 1, 654, "on the day of the count."), cell(1, 2, 666, "\\001\\002"),
        cell(2, 0, 636, "Adults"), cell(1, 1, 636, "\\031\\007 to \\015\\031 years"),
        cell(2, 1, 624, "on the day of the count."), cell(2, 2, 636, "40"),
        ...paragraph(590),
      ].join("\n")),
      stream("600 0 0 0 500 700 d1\n0 0 500 700 re f"),
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ]);
    const result = await convert(bytes);

    expect(tableRows(result.markdown)).toEqual([
      ["Group", "Description", "Code"],
      ["Children", "18 years or under on the day of the count.", "\uFFFD\uFFFD"],
      ["Adults", "18 to 31 years on the day of the count.", "40"],
    ]);
    // The paragraphs stay outside the table, on either side of it.
    expect(result.markdown).toMatch(/for readers\.[\s\S]*\| Group[\s\S]*\| Adults[\s\S]*This report/);
    const warnings = result.messages.filter((m) => m.code === "garbled_text");
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toMatch(/2 characters on page 1 have no Unicode mapping/);
    expect(result.messages.some((m) => m.code === "table_fallback")).toBe(false);
  });
});
