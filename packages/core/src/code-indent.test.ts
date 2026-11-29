// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

const T = "Times-Roman";
const C = "Courier";
/** Two lines of body text in Times, so that Courier is not the document's main font. */
const body = (y: number): TestPdfLine[] => [
  { text: "The function below returns one when its argument is true and zero otherwise.", x: 72, y, size: 11, font: T },
  { text: "It is short, but the indentation carries the meaning of the whole program.", x: 72, y: y - 14, size: 11, font: T },
];
/** One line of Courier 10pt. Each character is 6pt wide. */
const mono = (text: string, x: number, y: number): TestPdfLine => ({ text, x, y, size: 10, font: C });
const md = async (lines: TestPdfLine[]) => (await convert(makePdf({ pages: [lines] }))).markdown;

describe("code block indentation and spacing (LC-1)", () => {
  it("rebuilds indentation from the x position of each line", async () => {
    const out = await md([
      ...body(700),
      mono("def f(x):", 90, 650),
      mono("if x:", 114, 638),
      mono("return 1", 138, 626),
      mono("return 0", 114, 614),
    ]);
    expect(out).toContain("```\ndef f(x):\n    if x:\n        return 1\n    return 0\n```");
  });

  it("keeps indentation that is typed as spaces inside the string", async () => {
    const out = await md([
      ...body(700),
      mono("def g(y):", 90, 650),
      mono("    if y:", 90, 638),
      mono("        return 2", 90, 626),
      mono("    return 3", 90, 614),
    ]);
    expect(out).toContain("```\ndef g(y):\n    if y:\n        return 2\n    return 3\n```");
  });

  it("keeps runs of spaces inside a line (an ASCII box)", async () => {
    const out = await md([
      ...body(700),
      mono("+----+----+", 90, 650),
      mono("| a  | b  |", 90, 638),
      mono("| c  | d  |", 90, 626),
      mono("+----+----+", 90, 614),
    ]);
    expect(out).toContain("```\n+----+----+\n| a  | b  |\n| c  | d  |\n+----+----+\n```");
  });

  it("keeps a wide gap between two runs drawn on one line", async () => {
    const out = await md([
      ...body(700),
      mono("x = 1", 90, 650),
      mono("y = 2", 90, 638),
      mono("# two", 162, 638),
      mono("print(x + y)", 90, 626),
    ]);
    // "# two" starts 72pt right of the left edge: column 12 at 6pt a character.
    expect(out).toContain("```\nx = 1\ny = 2       # two\nprint(x + y)\n```");
  });
});
