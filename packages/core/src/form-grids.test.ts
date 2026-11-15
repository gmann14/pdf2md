// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { checkboxMark, fillForm, findCheckboxes, FORM_MARK_FONT, type FormText } from "./form-grids.js";
import { buildGrids, type Box, type Segment } from "./rulings.js";
import { makePdf, makeRawPdf, type TestPdfLine } from "./testing/make-pdf.js";

const corpus = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");
const pdf = (name: string) => new Uint8Array(readFileSync(resolve(corpus, name)));

const caption = (text: string, cellLeft: number, y: number): TestPdfLine => ({ text, x: cellLeft + 3, y, size: 6 });
const answer = (text: string, cellLeft: number, y: number): TestPdfLine =>
  ({ text, x: cellLeft + 3, y, size: 10, font: "Helvetica-Bold" });

/** A 2 x 3 grid of boxes (x 72, 250, 430, 540; y 730, 700, 670), a title, and four checkboxes. */
const flatForm = () =>
  makePdf({
    pages: [[
      { text: "Form 1040 Return", x: 72, y: 760, size: 14 },
      caption("Your first name and initial", 72, 722), caption("Last name", 250, 722), caption("Social security number", 430, 722),
      answer("John E.", 72, 708), answer("Michaels", 250, 708), answer("011 00 2222", 430, 708),
      caption("Home address", 72, 692), caption("City", 250, 692), caption("Apt. no.", 430, 692),
      answer("1040 Main Street", 72, 678), answer("Hometown", 250, 678),
      { text: "Single", x: 96, y: 640, size: 10 },
      { text: "Married filing jointly", x: 96, y: 625, size: 10 },
      { text: "Head of household", x: 96, y: 610, size: 10 },
      { text: "Qualifying widow(er)", x: 96, y: 595, size: 10 },
      { text: "X", x: 81.8, y: 622.5, size: 8 },
    ]],
    // Needs PRE-1: `rules` and `rects`.
    rules: [
      ...[730, 700, 670].map((y) => ({ page: 1, x1: 72, y1: y, x2: 540, y2: y })),
      ...[72, 250, 430, 540].map((x) => ({ page: 1, x1: x, y1: 670, x2: x, y2: 730 })),
    ],
    rects: [636, 621, 606, 591].map((y) => ({ page: 1, x: 80, y, w: 8, h: 8, fill: false as const })),
  });

describe("flat forms (TB-24)", () => {
  it("writes one line per caption and answer, in the right pairs", async () => {
    const { markdown } = await convert(flatForm());
    expect(markdown).toMatch(/^Your first name and initial: John E\.$/m);
    expect(markdown).toMatch(/^Last name: Michaels$/m);
    expect(markdown).toMatch(/^Social security number: 011 00 2222$/m);
    expect(markdown).toMatch(/^Home address: 1040 Main Street$/m);
    expect(markdown).toMatch(/^City: Hometown$/m);
    expect(markdown).toMatch(/^Apt\. no\.$/m);
    expect(markdown).not.toMatch(/^##/m);
    expect(markdown).not.toContain("|");
  });

  it("writes drawn squares as checkboxes and takes the X out of the text", async () => {
    const { markdown } = await convert(flatForm());
    expect(markdown).toMatch(/^- \[ \] Single$/m);
    expect(markdown).toMatch(/^- \[x\] Married filing jointly$/m);
    expect(markdown).toMatch(/^- \[ \] Head of household$/m);
    expect(markdown).toMatch(/^- \[ \] Qualifying widow\(er\)$/m);
    expect(markdown).not.toMatch(/\bX\b/);
  });

  it("still writes a ruled grid of one type size as a table", async () => {
    const X = [72, 200, 330, 460];
    const cells = [["Item", "Qty", "Price"], ["Pen", "4", "1.20"], ["Pad", "2", "3.50"], ["Ink", "1", "7.00"]];
    const lines: TestPdfLine[] = cells.flatMap((row, r) =>
      row.map((text, c) => ({ text, x: (X[c] as number) + 4, y: 700 - r * 20 - 14, size: 10 })));
    const { markdown } = await convert(makePdf({
      pages: [lines],
      rules: [
        ...[700, 680, 660, 640, 620].map((y) => ({ page: 1, x1: 72, y1: y, x2: 460, y2: y })),
        ...X.map((x) => ({ page: 1, x1: x, y1: 620, x2: x, y2: 700 })),
      ],
    }));
    expect(markdown).toContain("| Item | Qty | Price |");
    expect(markdown).not.toMatch(/^Item: /m);
  });

  it("splits the name captions of the tracked 1040 from the answers (runs without PRE-1)", async () => {
    const { markdown } = await convert(pdf("form-filled-1040.pdf"), { pages: [1] });
    expect(markdown).not.toContain("Your first name and initial Last name");
    expect(markdown).not.toMatch(/John E\. Michaels 011 00 2222/);
    expect(markdown).toMatch(/^Last name: Michaels$/m);
  });
});

// --- findCheckboxes: hand-made squares and items (y grows downwards, y is the baseline) ---

const text = (str: string, x: number, y: number, size = 10, fontName = "f1"): FormText =>
  ({ str, x, y, width: str.length * 0.5 * size, height: size, fontSize: size, fontName, page: 1 });
const square = (x: number, y: number, side = 8): Box => ({ x1: x, y1: y, x2: x + side, y2: y + side });

describe("findCheckboxes", () => {
  it("gives an empty square its label to the right", () => {
    const label = [text("Single", 96, 144), text("status", 130, 144)];
    const { boxes, consumed } = findCheckboxes([square(80, 136)], label);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ checked: false, label });
    expect(consumed).toEqual([]);
  });

  it("reads a tick drawn as a letter inside the square, and hands the letter back as consumed", () => {
    const tick = text("X", 81.8, 143.5, 8);
    const label = text("Married", 96, 144);
    const { boxes, consumed } = findCheckboxes([square(80, 136)], [tick, label]);
    expect(boxes[0]).toMatchObject({ checked: true, tick });
    expect(boxes[0]?.label).toEqual([label]);
    expect(consumed).toEqual([tick]);
    for (const mark of ["\u2713", "x", "\u2612"]) {
      expect(findCheckboxes([square(80, 136)], [text(mark, 81.5, 143.5, 8), label]).boxes[0]?.checked).toBe(true);
    }
  });

  it("stops the label at a wide gap, at another line and at the next square", () => {
    const items = [
      text("Yes", 96, 144), text("far away", 200, 144), text("Below", 96, 160),
      text("No", 136, 144),
    ];
    const { boxes } = findCheckboxes([square(80, 136), square(120, 136)], items);
    expect(boxes.map((b) => b.label.map((i) => i.str))).toEqual([["Yes"], ["No"]]);
  });

  it("skips a square with no label to its right, and one with a label too far away", () => {
    expect(findCheckboxes([square(80, 136)], [text("Left of it", 20, 144)]).boxes).toEqual([]);
    expect(findCheckboxes([square(80, 136)], [text("Far", 140, 144)]).boxes).toEqual([]);
    expect(findCheckboxes([square(80, 136)], []).boxes).toEqual([]);
  });

  it("keeps a tick whose square has no label in the text", () => {
    const tick = text("X", 81.8, 143.5, 8);
    expect(findCheckboxes([square(80, 136)], [tick])).toEqual({ boxes: [], consumed: [] });
  });

  it("skips a square that a form widget covers", () => {
    const label = text("Agree", 96, 144);
    const widget: Box = { x1: 80.5, y1: 136.5, x2: 88.5, y2: 144.5 };
    expect(findCheckboxes([square(80, 136)], [label], [widget]).boxes).toEqual([]);
    expect(findCheckboxes([square(80, 136)], [label], [{ x1: 300, y1: 300, x2: 308, y2: 308 }]).boxes).toHaveLength(1);
  });

  it("builds the marker item on the label's baseline, in the marker font", () => {
    const [hit] = findCheckboxes([square(80, 136)], [text("Single", 96, 144)]).boxes;
    expect(checkboxMark(hit as NonNullable<typeof hit>)).toMatchObject({
      str: "[ ]", x: 80, y: 144, fontName: FORM_MARK_FONT, page: 1,
    });
  });

  it("copes with thousands of squares", () => {
    const squares = Array.from({ length: 3000 }, (_, i) => square((i % 50) * 12, Math.floor(i / 50) * 12, 6));
    const items = squares.map((s, i) => text(`L${i}`, s.x2 + 1, s.y2, 4));
    expect(findCheckboxes(squares, items).boxes.length).toBeGreaterThan(0);
  });
});

// --- fillForm: grids built from drawn lines (y down) ---

const hLine = (y: number, x1: number, x2: number): Segment => ({ x1, y1: y, x2, y2: y });
const vLine = (x: number, y1: number, y2: number): Segment => ({ x1: x, y1, x2: x, y2 });
const gridOf = (xs: number[], ys: number[]) => {
  const segments = [
    ...ys.map((y) => hLine(y, xs[0] as number, xs[xs.length - 1] as number)),
    ...xs.map((x) => vLine(x, ys[0] as number, ys[ys.length - 1] as number)),
  ];
  const [grid] = buildGrids(segments);
  return grid as NonNullable<typeof grid>;
};
const cap = (str: string, x: number, y: number) => text(str, x + 3, y, 6, "reg");
const ans = (str: string, x: number, y: number) => text(str, x + 3, y, 10, "bold");

describe("fillForm", () => {
  // Rows: y 60-90 and 90-120 (down); columns x 72, 250, 430, 540.
  const grid = () => gridOf([72, 250, 430, 540], [60, 90, 120]);
  const formItems = () => [
    cap("Your first name and initial", 72, 68), cap("Last name", 250, 68), cap("Social security number", 430, 68),
    ans("John E.", 72, 82), ans("Michaels", 250, 82), ans("011 00 2222", 430, 82),
    cap("Home address", 72, 98), cap("City", 250, 98), cap("Apt. no.", 430, 98),
    ans("1040 Main Street", 72, 112), ans("Hometown", 250, 112),
  ];

  it("writes a pair per field cell and a lone caption for an empty box", () => {
    const cells = fillForm(grid(), formItems(), 10);
    expect(cells?.map((c) => c.text)).toEqual([
      "Your first name and initial: John E.",
      "Last name: Michaels",
      "Social security number: 011 00 2222",
      "Home address: 1040 Main Street",
      "City: Hometown",
      "Apt. no.",
    ]);
    expect(cells?.map((c) => c.kind)).toEqual(["pair", "pair", "pair", "pair", "pair", "caption"]);
  });

  it("writes no second colon when the caption already has one", () => {
    const items = formItems();
    items[1] = cap("Last name:", 250, 68);
    expect(fillForm(grid(), items, 10)?.[1]?.text).toBe("Last name: Michaels");
  });

  it("joins a two-line answer after the caption", () => {
    const items = formItems().filter((i) => i.str !== "Michaels");
    items.push(ans("line one", 250, 80), ans("line two", 250, 88));
    expect(fillForm(grid(), items, 10)?.[1]?.text).toBe("Last name: line one line two");
  });

  it("does not tell a caption from an answer of one size by the font alone", () => {
    const same = (str: string, x: number, y: number, font: string) => text(str, x + 3, y, 8, font);
    const items = [
      same("Name", 72, 68, "reg"), same("Ann", 72, 82, "bold"),
      same("Town", 250, 68, "reg"), same("Ely", 250, 82, "bold"),
      same("Zip", 430, 68, "reg"), same("CB1", 430, 82, "bold"),
    ];
    expect(fillForm(grid(), items, 10)).toBeNull();
  });

  it("reads field cells that are open on one side", () => {
    const full = grid();
    const open = { ...full, cells: full.cells.map((cell) => ({ ...cell, closed: false })) };
    const cells = fillForm(open, formItems().slice(0, 6), 10);
    expect(cells?.map((c) => c.text)).toEqual([
      "Your first name and initial: John E.", "Last name: Michaels", "Social security number: 011 00 2222",
    ]);
  });

  it("gives null for a ruled data table of one type size", () => {
    const rows = [["Item", "Qty", "Price"], ["Pen", "4", "1.20"]];
    const items = rows.flatMap((row, r) => row.map((str, c) => text(str, [72, 250, 430][c] as number + 3, 82 + r * 30)));
    expect(fillForm(grid(), items, 10)).toBeNull();
  });

  it("gives null for a grid with only two field cells", () => {
    const items = [
      cap("Last name", 72, 68), ans("Michaels", 72, 82),
      cap("City", 250, 68), ans("Hometown", 250, 82),
    ];
    expect(fillForm(grid(), items, 10)).toBeNull();
  });

  it("gives null for a grid with no text", () => {
    expect(fillForm(grid(), [], 10)).toBeNull();
  });
});

describe("flat forms through convert (more cases)", () => {
  const box = (page: number, y: number) => ({ page, x: 80, y, w: 8, h: 8, fill: false as const });

  it("converts a page whose only text is one checkbox label", async () => {
    const result = await convert(makePdf({
      pages: [[{ text: "I agree", x: 96, y: 640, size: 10 }]],
      rects: [box(1, 636)],
    }));
    expect(result.status).toBe("success");
    expect(result.markdown).toBe("- [ ] I agree");
  });

  it("keeps each checkbox on its own page", async () => {
    const result = await convert(makePdf({
      pages: [
        [{ text: "Intro text", x: 72, y: 700, size: 10 }, { text: "First", x: 96, y: 640, size: 10 }],
        [{ text: "Other text", x: 72, y: 700, size: 10 }, { text: "Second", x: 96, y: 640, size: 10 }],
      ],
      rects: [box(1, 636), box(2, 636)],
    }), { perPage: true });
    expect(result.pages?.[0]?.markdown).toBe("Intro text\n\n- [ ] First");
    expect(result.pages?.[1]?.markdown).toBe("Other text\n\n- [ ] Second");
  });

  it("keeps boxes on one line in left to right order", async () => {
    const result = await convert(makePdf({
      pages: [[{ text: "Yes", x: 96, y: 640, size: 10 }, { text: "No", x: 176, y: 640, size: 10 }]],
      rects: [box(1, 636), { ...box(1, 636), x: 160 }],
    }));
    expect(result.markdown).toBe("- [ ] Yes\n\n- [ ] No");
  });

  it("does not read a filled-only square as a checkbox", async () => {
    const result = await convert(makePdf({
      pages: [[{ text: "Bullet", x: 96, y: 640, size: 10 }]],
      rects: [{ page: 1, x: 80, y: 636, w: 8, h: 8, fill: 0 }],
    }));
    expect(result.markdown).not.toContain("[ ]");
  });
});

// --- review fixes ---

describe("drawn checkboxes: review fixes", () => {
  const prose = (y: number): TestPdfLine => ({ text: "This is an ordinary sentence of body text for the page.", x: 72, y, size: 10 });
  const sq = (x: number, y: number) => ({ page: 1, x, y, w: 8, h: 8, fill: false as const });

  it("does not give a box the label of the next box when the labels are on the left", () => {
    // Yes [X]  No [ ]: each label ends 4 pt before its own box.
    const yes = text("Yes", 199, 144);
    const tick = text("X", 219.5, 143.5, 8);
    const no = text("No", 236, 144);
    const squares = [square(218, 136), square(250, 136)];
    expect(findCheckboxes(squares, [yes, tick, no])).toEqual({ boxes: [], consumed: [] });
    // The other order of the squares in the file gives the same.
    expect(findCheckboxes([...squares].reverse(), [yes, tick, no])).toEqual({ boxes: [], consumed: [] });
    // Three in a row.
    const maybe = text("Maybe", 268, 144);
    expect(findCheckboxes([...squares, square(302, 136)], [yes, tick, no, maybe]).boxes).toEqual([]);
    // Labels on the right, and a last box with nothing after it: the labels stay.
    const a = text("A", 91, 144);
    const b = text("B", 121, 144);
    const right = findCheckboxes([square(80, 136), square(110, 136), square(140, 136)], [a, b]);
    expect(right.boxes.map((hit) => hit.label)).toEqual([[a], [b]]);
  });

  it("does not write the tick of Yes on No (labels on the left)", async () => {
    const { markdown } = await convert(makePdf({
      pages: [[
        prose(700),
        { text: "Are you a citizen?", x: 72, y: 660, size: 10 },
        { text: "Yes", x: 198, y: 660, size: 10 },
        { text: "X", x: 219.5, y: 660.8, size: 8 },
        { text: "No", x: 234, y: 660, size: 10 },
        prose(620),
      ]],
      rects: [sq(218, 659), sq(250, 659)],
    }));
    expect(markdown).not.toContain("[x] No");
    expect(markdown).not.toContain("[ ] No");
    expect(markdown).toContain("Yes X No");
  });

  it("reads a multiplication sign and the heavy crosses in a box as ticks", () => {
    const label = text("Married", 96, 144);
    for (const mark of ["×", "✕", "✖"]) {
      const tick = text(mark, 81.5, 143.5, 8);
      expect(findCheckboxes([square(80, 136)], [tick, label])).toMatchObject({ boxes: [{ checked: true }], consumed: [tick] });
    }
    // The same sign in running text, outside any square, is left alone.
    const times = text("×", 150, 144);
    expect(findCheckboxes([square(80, 136)], [label, times])).toMatchObject({ boxes: [{ checked: false }], consumed: [] });
  });

  it("keeps the checkboxes of the left column in the left column", async () => {
    const lines: TestPdfLine[] = [];
    const rects = [];
    for (let i = 0; i < 30; i++) {
      const y = 740 - i * 14;
      if (i >= 10 && i < 13) {
        lines.push({ text: `Left option ${i}`, x: 88, y, size: 10 });
        rects.push(sq(74, y - 1));
      } else if (i === 13) {
        // Two boxes on one line.
        lines.push({ text: "Yes", x: 88, y, size: 10 }, { text: "No", x: 174, y, size: 10 });
        rects.push(sq(74, y - 1), sq(160, y - 1));
      } else lines.push({ text: `Left column prose line ${i} runs on for a while yes`, x: 72, y, size: 10 });
      if (i >= 20 && i < 23) {
        lines.push({ text: `Right option ${i}`, x: 346, y, size: 10 });
        rects.push(sq(332, y - 1));
      } else lines.push({ text: `Right column prose line ${i} runs on for a while ok`, x: 330, y, size: 10 });
    }
    const { markdown } = await convert(makePdf({ pages: [lines], rects }));
    const at = (needle: string) => {
      const index = markdown.indexOf(needle);
      expect(index, needle).toBeGreaterThanOrEqual(0);
      return index;
    };
    const order = [
      "Left column prose line 9 ", "- [ ] Left option 10", "- [ ] Left option 11", "- [ ] Left option 12",
      "- [ ] Yes", "- [ ] No", "Left column prose line 14 ", "Right column prose line 0 ", "Right column prose line 19 ",
      "- [ ] Right option 20", "- [ ] Right option 21", "- [ ] Right option 22", "Right column prose line 23 ",
    ].map(at);
    expect(order).toEqual([...order].sort((p, q) => p - q));
  });

  // Not fixed: the square reader does not know the fill colour, so a black
  // bullet or a legend swatch that is filled and stroked reads as an empty
  // checkbox. The fix is to follow the fill colour in `walkPaths` and to count
  // a filled-and-stroked square only when its fill is white or pale.
  it.fails("does not read a filled-and-stroked black bullet or a legend swatch as a checkbox", async () => {
    const content = [
      "BT /F1 10 Tf 72 700 Td (This is an ordinary sentence of body text for the page.) Tj ET",
      "0 0 0 rg 0 0 0 RG",
      "74 659 6 6 re B", "BT /F1 10 Tf 88 660 Td (First bullet point of the list) Tj ET",
      "74 645 6 6 re B", "BT /F1 10 Tf 88 646 Td (Second bullet point of the list) Tj ET",
      "1 0 0 rg 74 600 7 7 re B", "0 g BT /F1 10 Tf 88 601 Td (Revenue) Tj ET",
      "0 0 1 rg 174 600 7 7 re B", "0 g BT /F1 10 Tf 188 601 Td (Costs) Tj ET",
      "BT /F1 10 Tf 72 560 Td (This is an ordinary sentence of body text for the page.) Tj ET",
    ].join("\n");
    const { markdown } = await convert(makeRawPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]));
    expect(markdown).toContain("First bullet point of the list");
    expect(markdown).not.toContain("[ ]");
  });
});
