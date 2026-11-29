// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

const T = "Times-Roman";
const C = "Courier";
const body = (y: number): TestPdfLine[] => [
  { text: "The function below returns one when its argument is true and zero otherwise.", x: 72, y, size: 11, font: T },
  { text: "It is short, but the indentation carries the meaning of the whole program.", x: 72, y: y - 14, size: 11, font: T },
];
const mono = (text: string, x: number, y: number): TestPdfLine => ({ text, x, y, size: 10, font: C });
const md = async (lines: TestPdfLine[]) => (await convert(makePdf({ pages: [lines] }))).markdown;

describe("code wins over table and list for monospace blocks (LC-5)", () => {
  it("fences grammar productions instead of making a table", async () => {
    const out = await md([
      ...body(700),
      mono("expr", 90, 650),
      mono("= term", 150, 650),
      mono("term", 90, 638),
      mono("= factor", 150, 638),
      mono("factor", 90, 626),
      mono("= number", 150, 626),
    ]);
    expect(out).not.toContain("| expr");
    // \s+ so that this test does not depend on LC-1 (spacing inside a line).
    expect(out).toMatch(/```\nexpr\s+= term\nterm\s+= factor\nfactor\s+= number\n```/);
  });

  it("fences code whose first line starts with two dashes", async () => {
    const out = await md([...body(700), mono("-- comment about x", 90, 650), mono("x = 1", 90, 638)]);
    expect(out).toContain("```\n-- comment about x\nx = 1\n```");
  });

  it("fences a YAML step that starts with a dash (a dash list item in a monospace font)", async () => {
    const out = await md([
      ...body(700),
      mono("- name: build", 90, 650),
      mono("run: make all", 102, 638),
    ]);
    expect(out).toMatch(/```\n- name: build\n\s*run: make all\n```/);
  });

  it("keeps a bulleted list of file names in a monospace font as a list", async () => {
    const out = await md([
      ...body(700),
      mono("\x95 notes.txt", 90, 650),
      mono("\x95 readme.md", 90, 620),
    ]);
    expect(out).toContain("- notes.txt");
    expect(out).not.toContain("```");
  });

  it("keeps the cells of a monospace table on their rows when the PDF draws it column by column", async () => {
    // Drawn in this order, PDF.js marks the end of a line after every cell.
    const out = await md([
      ...body(700),
      mono("Name", 90, 650),
      mono("Alice", 90, 638),
      mono("Bob", 90, 626),
      mono("Age", 192, 650),
      mono("30", 192, 638),
      mono("25", 192, 626),
    ]);
    expect(out).toContain("```\nName             Age\nAlice            30\nBob              25\n```");
  });
});
