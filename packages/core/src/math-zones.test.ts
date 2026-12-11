// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

const prose = (text: string, y: number): TestPdfLine => ({ text, x: 72, y, size: 11 });
const before = (y: number): TestPdfLine[] => [
  prose("First paragraph of prose that comes before the equation here.", y),
  prose("Second line of the first paragraph is also plain prose here.", y - 14),
];
const after = (y: number): TestPdfLine[] => [
  prose("Paragraph after the equation continues with plain prose here.", y),
  prose("Another line of the paragraph after the equation sits here.", y - 14),
];
const lineAt = (x: number, y: number, text: string, font?: string): TestPdfLine => ({ text, x, y, size: 11, font });

async function markdownOf(lines: TestPdfLine[]): Promise<string> {
  const result = await convert(makePdf({ pages: [lines] }));
  return result.markdown;
}
/** The lines of the output, with backslash escapes (IN-1) removed so the characters can be compared. */
const outputLines = (markdown: string) => markdown.replace(/\\(?=[^\w\s])/g, "").split("\n");

describe("IN-11: a display equation is kept whole and is not read as a heading, bullet or emphasis", () => {
  // Passes today. It is the audit's own test for CONV C-34 and must keep passing.
  it("keeps a numbered equation on one line between two paragraphs", async () => {
    const markdown = await markdownOf([...before(720), lineAt(250, 660, "a + b = c"), lineAt(520, 660, "(1)"), ...after(620)]);
    expect(outputLines(markdown)).toContain("a + b = c (1)");
    expect(markdown).not.toContain("|");
  });

  it.each([
    ["a hyphen", "- c + d"],
    ["a middle dot", "\xB7 b = c"],
  ])("does not make a list item of an equation line that starts with %s", async (_name, continuation) => {
    const markdown = await markdownOf([...before(720), lineAt(230, 660, "f(x) = a + b"), lineAt(250, 636, continuation), ...after(600)]);
    expect(markdown).not.toMatch(/^[-*+]\s/m);
    // The two lines of the equation stay together, in order, in one paragraph.
    const joined = continuation.replace("\xB7", "·");
    expect(outputLines(markdown)).toContain(`f(x) = a + b ${joined}`);
  });

  it.each(["2 X = Y + 1", "SIN X = Y"])("does not make a heading of the equation line %j", async (equation) => {
    const markdown = await markdownOf([...before(720), lineAt(250, 660, equation), ...after(630)]);
    expect(markdown).not.toMatch(/^#/m);
    expect(outputLines(markdown)).toContain(equation);
  });

  it("does not wrap italic variables in emphasis markers", async () => {
    const markdown = await markdownOf([
      ...before(720),
      lineAt(250, 660, "x", "Times-Italic"),
      lineAt(262, 660, "+"),
      lineAt(276, 660, "y", "Times-Italic"),
      lineAt(288, 660, "="),
      lineAt(300, 660, "z", "Times-Italic"),
      ...after(630),
    ]);
    expect(markdown).not.toContain("*");
    expect(outputLines(markdown)).toContain("x + y = z");
  });

  it("keeps a stacked fraction and its number in order on one line", async () => {
    // Numerator "a + b" above the line, denominator "c + d" below it, number at the right margin.
    const markdown = await markdownOf([
      ...before(720),
      lineAt(250, 660, "x ="),
      lineAt(280, 667, "a + b"),
      lineAt(280, 653, "c + d"),
      lineAt(520, 660, "(2)"),
      ...after(620),
    ]);
    expect(outputLines(markdown)).toContain("x = a + b c + d (2)");
  });

  it("puts an equation that sits tight against prose in its own paragraph", async () => {
    const markdown = await markdownOf([
      ...before(720),
      lineAt(250, 692, "a + b = c"),
      ...after(678),
    ]);
    expect(markdown).toMatch(/\n\na \+ b = c\n\n/);
  });

  // Passes today. After IN-1 the characters are escaped, so compare without the backslashes.
  it("keeps * and _ characters in a formula", async () => {
    const markdown = await markdownOf([...before(720), lineAt(250, 660, "y = a*b + c*d and k_1 * m_2"), ...after(630)]);
    expect(outputLines(markdown)).toContain("y = a*b + c*d and k_1 * m_2");
  });
});

describe("IN-11: prose, real lists and real headings are left alone", () => {
  it("keeps a real hyphen list, a numbered heading and a prose line that holds an equals sign", async () => {
    const markdown = await markdownOf([
      ...before(720),
      prose("- first item of a real list", 676),
      prose("- second item of a real list", 654),
      prose("- third item of a real list", 632),
      prose("2 Introduction", 594),
      prose("Set x = 3 in the config file and run the tool again.", 574),
      prose("The tool reads the file and prints a short report for you.", 560),
    ]);
    expect(markdown).toMatch(/^- first item of a real list$/m);
    expect(markdown).toMatch(/^- third item of a real list$/m);
    expect(markdown).toMatch(/^## 2 Introduction$/m);
    expect(markdown).toContain("Set x = 3 in the config file and run the tool again. The tool reads the file");
  });

  it("keeps emphasis on a word inside a prose line that holds an equals sign", async () => {
    const markdown = await markdownOf([
      ...before(720),
      lineAt(72, 680, "Set x = 3 in the "),
      lineAt(190, 680, "config", "Times-Italic"),
      lineAt(225, 680, " file and run the tool again."),
      prose("The tool reads the file and prints a short report for you.", 666),
    ]);
    expect(markdown).toContain("Set x = 3 in the *config* file and run the tool again.");
  });
});

describe("IN-11: lines that only look like maths", () => {
  it("keeps a wrapped prose line that ends in a formula inside its paragraph", async () => {
    const markdown = await markdownOf([
      prose("The generator is trained so that it can minimise the following cost, which we write as", 700),
      prose("log(1 - D(G(z))) = 0", 686),
      prose("The discriminator is trained at the same time on real and generated data.", 672),
    ]);
    expect(markdown).not.toMatch(/\n\n/);
  });

  it("keeps table rows that hold a plus sign and a label as a table", async () => {
    const row = (name: string, a: string, b: string, y: number): TestPdfLine[] => [
      lineAt(72, y, name),
      lineAt(250, y, a),
      lineAt(350, y, b),
    ];
    const markdown = await markdownOf([
      ...row("Model", "BLEU", "Cost", 700),
      ...row("GNMT + RL", "24.6", "2.3", 686),
      ...row("ConvS2S", "25.2", "9.6", 672),
      ...row("Transformer", "28.4", "2.3", 658),
    ]);
    expect(markdown).toMatch(/^\| GNMT \+ RL/m);
  });
});

describe("IN-11: a list item that holds an equation stays a list item", () => {
  const intro = [
    prose("The study used the following inclusion criteria for every patient who took part.", 740),
    prose("They were applied at the first visit and checked again at the second visit.", 726),
  ];

  it("keeps the items of a bulleted list that are short equations", async () => {
    // \x95 is the bullet in WinAnsi, which is what makePdf writes.
    const markdown = await markdownOf([
      ...intro,
      prose("\x95 Adults who gave written consent before the first visit", 690),
      prose("\x95 n = 120", 668),
      prose("\x95 BMI > 30", 646),
      prose("\x95 p = 0.05", 624),
      prose("\x95 No history of heart disease in the last five years", 602),
    ]);
    expect(markdown).toMatch(/^- n = 120$/m);
    expect(markdown).toMatch(/^- p = 0\.05$/m);
    expect(markdown).not.toContain("\u2022");
  });

  it("keeps the items of a numbered list that are short equations", async () => {
    const markdown = await markdownOf([
      ...intro,
      prose("1. Set the base rate for the year", 690),
      prose("2. x = 5", 668),
      prose("3. y = x + 2", 646),
      prose("4. Report the total to the board", 624),
    ]);
    expect(markdown).toMatch(/^2\. x = 5$/m);
    expect(markdown).toMatch(/^3\. y = x \+ 2$/m);
  });
});
