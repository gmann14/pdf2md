import { makePdf, makeRawPdf, type TestPdfLine, type TestPdfOptions, type TestPdfOutlineEntry } from "../../packages/core/src/testing/make-pdf";
import type { StructureTruth } from "../types";

export interface GeneratedFixture {
  name: string;
  pdf: Uint8Array;
  /** Body lines in the order a person reads them. */
  readingOrder: string[];
  /** Only the fields this fixture has an answer for. */
  truth: Partial<StructureTruth>;
}

const WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu".split(" ");

/** A repeatable line of filler words. No randomness: the same seed gives the same line. */
export function sentence(seed: number, words: number): string {
  return Array.from({ length: words }, (_, i) => WORDS[(seed * 7 + i * 5 + (seed % 3) * i) % WORDS.length]).join(" ");
}

function column(x: number, count: number, seed: number, words: number): { lines: TestPdfLine[]; text: string[] } {
  const lines: TestPdfLine[] = [];
  const text: string[] = [];
  for (let i = 0; i < count; i++) {
    const line = sentence(seed + i, words);
    lines.push({ text: line, x, y: 700 - i * 14, size: 10 });
    text.push(line);
  }
  return { lines, text };
}

function columnsFixture(name: string, xs: number[], words: number): GeneratedFixture {
  const columns = xs.map((x, i) => column(x, 30, 1 + i * 100, words));
  return {
    name,
    pdf: makePdf({ pages: [columns.flatMap((c) => c.lines)] }),
    readingOrder: columns.flatMap((c) => c.text),
    truth: { blocks: columns.map((c) => c.text.join(" ")) },
  };
}

const PRICE_GRID = [
  ["Item", "Qty", "Price"],
  ["Apple", "3", "1.20"],
  ["Pear", "5", "0.80"],
  ["Plum", "12", "2.45"],
  ["Fig", "7", "3.10"],
];

/** The price table with or without drawn cell borders. Same text, same positions. */
function priceTable(name: string, ruled: boolean): GeneratedFixture {
  const before = "Fruit prices for the week are listed in the table below.";
  const after = "Prices include tax and are shown in pounds.";
  const lines: TestPdfLine[] = [{ text: before, x: 72, y: 720, size: 11 }];
  PRICE_GRID.forEach((row, r) =>
    row.forEach((cell, c) => lines.push({ text: cell, x: 72 + c * 150, y: 690 - r * 18, size: 11, font: r === 0 ? "Helvetica-Bold" : undefined })),
  );
  lines.push({ text: after, x: 72, y: 580, size: 11 });
  const borders: Pick<TestPdfOptions, "rules"> = {};
  if (ruled) {
    // Row r has its baseline at 690 - r * 18, so the row borders sit at 703 - k * 18.
    const top = 703;
    const bottom = top - PRICE_GRID.length * 18;
    borders.rules = [
      ...Array.from({ length: PRICE_GRID.length + 1 }, (_, k) => ({ page: 1, x1: 66, y1: top - k * 18, x2: 66 + 3 * 150, y2: top - k * 18 })),
      ...Array.from({ length: 4 }, (_, c) => ({ page: 1, x1: 66 + c * 150, y1: top, x2: 66 + c * 150, y2: bottom })),
    ];
  }
  return { name, pdf: makePdf({ pages: [lines], ...borders }), readingOrder: [before, ...PRICE_GRID.map((row) => row.join(" ")), after], truth: { tables: [PRICE_GRID] } };
}

const HEADINGS = [
  { title: "Annual Report", level: 1, size: 24 },
  { title: "Methods", level: 2, size: 16 },
  { title: "Data sources", level: 3, size: 13 },
  { title: "Results", level: 2, size: 16 },
];

/** The same four headings as a bookmark tree, nested by level. */
function headingOutline(): TestPdfOutlineEntry[] {
  const roots: TestPdfOutlineEntry[] = [];
  const stack: { level: number; entry: TestPdfOutlineEntry }[] = [];
  for (const { title, level } of HEADINGS) {
    const entry: TestPdfOutlineEntry = { title, page: 1 };
    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
    const parent = stack[stack.length - 1]?.entry;
    if (parent) (parent.children ??= []).push(entry);
    else roots.push(entry);
    stack.push({ level, entry });
  }
  return roots;
}

function headingsBySize(withOutline = false): GeneratedFixture {
  const headings = HEADINGS;
  const lines: TestPdfLine[] = [];
  const order: string[] = [];
  let y = 740;
  headings.forEach((heading, i) => {
    lines.push({ text: heading.title, x: 72, y, size: heading.size, font: "Helvetica-Bold" });
    order.push(heading.title);
    y -= 34;
    for (let k = 0; k < 2; k++) {
      const body = sentence(3 + i * 2 + k, 12);
      lines.push({ text: body, x: 72, y, size: 11 });
      order.push(body);
      y -= 14;
    }
    y -= 22;
  });
  return { name: withOutline ? "outline" : "headings-by-size", pdf: makePdf({ pages: [lines], ...(withOutline ? { outline: headingOutline() } : {}) }), readingOrder: order, truth: { headings: headings.map(({ title, level }) => ({ title, level })) } };
}

function nestedList(): GeneratedFixture {
  // makePdf writes Latin-1 bytes with WinAnsiEncoding, where the bullet is byte 0x95.
  const bullet = "\u0095";
  const intro = ["Shopping notes for the weekend trip are written below for everyone.", "They cover fruit and vegetables and the three steps for the evening meal."];
  const middle = "The steps for the meal follow in the order they should be done.";
  const lines: TestPdfLine[] = [
    { text: intro[0], x: 72, y: 720, size: 11 },
    { text: intro[1], x: 72, y: 706, size: 11 },
    { text: `${bullet} Fruit`, x: 72, y: 680, size: 11 },
    { text: `${bullet} Apple`, x: 96, y: 664, size: 11 },
    { text: `${bullet} Pear`, x: 96, y: 648, size: 11 },
    { text: `${bullet} Veg`, x: 72, y: 632, size: 11 },
    { text: middle, x: 72, y: 606, size: 11 },
    { text: "3. Wash", x: 72, y: 580, size: 11 },
    { text: "4. Chop", x: 72, y: 564, size: 11 },
    { text: "5. Cook", x: 72, y: 548, size: 11 },
  ];
  return {
    name: "nested-list",
    pdf: makePdf({ pages: [lines] }),
    readingOrder: [...intro, "Fruit", "Apple", "Pear", "Veg", middle, "Wash", "Chop", "Cook"],
    truth: {
      listItems: [
        { text: "Fruit", ordered: false, depth: 0 },
        { text: "Apple", ordered: false, depth: 1 },
        { text: "Pear", ordered: false, depth: 1 },
        { text: "Veg", ordered: false, depth: 0 },
        { text: "Wash", ordered: true, depth: 0, marker: 3 },
        { text: "Chop", ordered: true, depth: 0, marker: 4 },
        { text: "Cook", ordered: true, depth: 0, marker: 5 },
      ],
    },
  };
}

function codeBlock(): GeneratedFixture {
  const code = ["def area(w, h):", "    total = w * h", "    return total", "print(area(2, 3))"];
  const before = "The function below multiplies two numbers and prints the result.";
  const after = "The output is the number six, as expected.";
  const lines: TestPdfLine[] = [{ text: before, x: 72, y: 720, size: 11 }];
  code.forEach((line, i) => {
    const indent = line.length - line.trimStart().length;
    // Courier is 600 units wide, so one character at 10 pt is 6 pt.
    lines.push({ text: line.trimStart(), x: 72 + indent * 6, y: 690 - i * 13, size: 10, font: "Courier" });
  });
  lines.push({ text: after, x: 72, y: 620, size: 11 });
  return { name: "code-block", pdf: makePdf({ pages: [lines] }), readingOrder: [before, ...code.map((l) => l.trim()), after], truth: { codeLines: code } };
}

function footnotes(): GeneratedFixture {
  const body = [
    { text: "Sales rose in the second quarter of the year.", marker: "1", width: 216.4 },
    { text: "Costs fell by a similar amount over the same period.", marker: "2", width: 253.1 },
    { text: "The board will meet again in the autumn to review both results.", marker: "" },
  ];
  const notes = [
    { marker: "1", text: "Figures are taken from the audited accounts." },
    { marker: "2", text: "Costs exclude one-off tax payments." },
  ];
  const lines: TestPdfLine[] = [];
  body.forEach((line, i) => {
    const y = 700 - i * 20;
    lines.push({ text: line.text, x: 72, y, size: 11 });
    // `width` is the measured Helvetica width of the text at 11 pt, so the marker follows it directly.
    if (line.marker) lines.push({ text: line.marker, x: 72 + (line.width ?? 0), y, size: 7, rise: 4 });
  });
  notes.forEach((note, i) => lines.push({ text: `${note.marker} ${note.text}`, x: 72, y: 90 - i * 11, size: 8 }));
  return {
    name: "footnotes",
    pdf: makePdf({ pages: [lines] }),
    readingOrder: [...body.map((line) => line.text), ...notes.map((note) => note.text)],
    truth: { footnotes: notes },
  };
}

/**
 * A Type 3 font with its own character map. Each glyph is a small filled box, so no font file is needed.
 * Character codes are small numbers, not ASCII, so only the `/ToUnicode` map says what they mean.
 * One code maps to the two letters "fi".
 */
function customEncoding(): GeneratedFixture {
  const text = ["the first fine office files are fixed", "a final finish for the fixed file"];
  // The ligature "\uFB01" is one code that stands for the two letters "fi".
  const LIGATURE = "\uFB01";
  const tokens = text.map((line) => {
    const out: string[] = [];
    for (let i = 0; i < line.length; i++) {
      if (line.startsWith("fi", i)) {
        out.push(LIGATURE);
        i++;
      } else out.push(line[i]);
    }
    return out;
  });
  const alphabet = [...new Set(tokens.flat())].sort();
  const codeOf = (unit: string): number => alphabet.indexOf(unit) + 1;
  const hex = (n: number, digits: number): string => n.toString(16).toUpperCase().padStart(digits, "0");
  const unicodeOf = (unit: string): string =>
    unit === LIGATURE ? "00660069" : hex(unit.charCodeAt(0), 4);

  const glyphIds = alphabet.map((_, i) => 7 + i); // objects 7 onward
  const glyphName = (i: number): string => `g${i + 1}`;
  const stream = (dict: string, data: string): string => `<< ${dict}/Length ${data.length} >>\nstream\n${data}\nendstream`;
  const cmap = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
    "1 begincodespacerange <00> <FF> endcodespacerange",
    `${alphabet.length} beginbfchar`,
    ...alphabet.map((unit) => `<${hex(codeOf(unit), 2)}> <${unicodeOf(unit)}>`),
    "endbfchar",
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
  const content = text
    .map((_, n) => `BT /F1 12 Tf 1 0 0 1 72 ${700 - n * 24} Tm <${tokens[n].map((u) => hex(codeOf(u), 2)).join("")}> Tj ET`)
    .join("\n");
  const widths = alphabet.map((unit) => (unit === " " ? 300 : unit === LIGATURE ? 700 : 600));
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    stream("", content),
    [
      "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 700 700] /FontMatrix [0.001 0 0 0.001 0 0]",
      `/CharProcs << ${alphabet.map((_, i) => `/${glyphName(i)} ${glyphIds[i]} 0 R`).join(" ")} >>`,
      `/Encoding << /Type /Encoding /Differences [1 ${alphabet.map((_, i) => `/${glyphName(i)}`).join(" ")}] >>`,
      `/FirstChar 1 /LastChar ${alphabet.length} /Widths [${widths.join(" ")}]`,
      "/ToUnicode 6 0 R >>",
    ].join(" "),
    stream("", cmap),
    ...alphabet.map((unit, i) =>
      stream("", unit === " " ? `${widths[i]} 0 d0` : `${widths[i]} 0 0 0 ${widths[i] - 100} 600 d1 50 0 ${widths[i] - 150} 600 re f`),
    ),
  ];
  return {
    name: "custom-encoding",
    pdf: makeRawPdf(objects),
    readingOrder: text,
    truth: { blocks: [text.join(" ")] },
  };
}

export const GENERATED_FIXTURES: GeneratedFixture[] = [
  columnsFixture("two-columns", [72, 320], 6),
  columnsFixture("three-columns", [60, 230, 400], 4),
  priceTable("borderless-table", false),
  headingsBySize(),
  nestedList(),
  codeBlock(),
  priceTable("ruled-table", true),
  footnotes(),
  headingsBySize(true),
  customEncoding(),
];

export function fixture(name: string): GeneratedFixture {
  const found = GENERATED_FIXTURES.find((f) => f.name === name);
  if (!found) throw new Error(`no generated fixture named ${name}`);
  return found;
}
